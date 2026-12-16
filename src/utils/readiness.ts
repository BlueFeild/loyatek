import { prisma } from "../config/db";

// قاعدة البيانات بترد؟ أول نتيجة في خلال timeoutMs، ونفس النتيجة لثانية (عشان حد مايغرقهاش بالسؤال)
let last: { at: number; value: Promise<boolean> } | null = null;

export function databaseReady(timeoutMs = 2000, ping: () => Promise<unknown> = () => prisma.$queryRaw`SELECT 1`, now = Date.now()): Promise<boolean> {
  if (last && now - last.at < 1000) return last.value;
  let timer: NodeJS.Timeout;
  const value = Promise.race([
    ping().then(() => true, () => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
  last = { at: now, value };
  return value;
}
