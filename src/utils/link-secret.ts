// مفتاح توقيع اللينكات (إدارة الحجز، كارت الولاء، لينكات الـ SMS...): المتغير الخاص لو موجود، وإلا مفتاح الدخول.
// على السيرفر الحقيقي مفيش قيمة احتياطية مكتوبة في الكود (SEC-R-15): كان أي حد شاف الكود يقدر يزوّر لينك.
// القيم الحالية مابتتغيرش (JWT_ACCESS_SECRET موجود دايمًا هناك) فاللينكات القديمة شغالة زي ما هي
export function linkSecret(devFallback: string, ...names: string[]): string {
  for (const n of [...names, "JWT_ACCESS_SECRET"]) if (process.env[n]) return process.env[n]!;
  if (process.env.NODE_ENV === "production") throw new Error("JWT_ACCESS_SECRET is missing");
  return devFallback;
}
