import type { Request } from "express";
import { clientIp } from "./visitor-country";
import { envNumber, SlidingWindowLimiter } from "./rate-limit";

// صفحات "حالة الدفع" العامة: كل فتحة كانت بتسأل بوابة الدفع (تدقيق PAY-R-13) - تكرارها آلاف المرات ممكن يخلي
// البوابة توقف حساب التاجر. بعد الحد العميل بيشوف آخر حالة متسجّلة عندنا، بس مابنسألش البوابة.
// بتتنادى بس لما هنسأل البوابة فعلًا: طلب كاش أو مدفوع خلاص مابيتحسبش (تدقيق N6)
const WINDOW = 10 * 60_000;
const perOrder = new SlidingWindowLimiter(envNumber("PAYMENT_CHECKS_PER_ORDER_10MIN", 20), WINDOW);
// حد واسع للـ IP: شبكات الموبايل والكافيهات ناس كتير على نفس الـ IP
const perIp = new SlidingWindowLimiter(envNumber("PAYMENT_CHECKS_PER_10MIN", 300), WINDOW);
// أول 3 مرات لكل طلب مسموحة دايمًا: اللي دفع فعلًا مايتظلمش بسبب غيره على نفس الشبكة (أرقام الطلبات مابتتخمّنش)
const firstChecks = new SlidingWindowLimiter(3, WINDOW);

export function mayAskGateway(req: Request, orderId: string): boolean {
  const ip = clientIp(req);
  const key = `${ip}:${orderId}`;
  const overOrder = perOrder.hit(key);
  const overIp = perIp.hit(ip);
  return !firstChecks.hit(key) || (!overOrder && !overIp);
}
