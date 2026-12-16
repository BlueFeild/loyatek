import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { zodMessage } from "../../utils/validation";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { clientIp } from "../../utils/visitor-country";

// حد لكل جهاز (SEC-R-04): قبل كده أي سكريبت كان يقدر يملا صندوق الرسايل وقاعدة البيانات
const contactLimiter = new SlidingWindowLimiter(envNumber("CONTACT_MESSAGES_PER_10MIN", 5), 10 * 60_000);
const contactTryLimiter = new SlidingWindowLimiter(60, 10 * 60_000);

// راوتر عام بالكامل - زائر الموقع بيبعت رسالة قبل ما يبقى عنده حساب أصلاً
export const publicContactRouter = Router();

const contactSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  businessEmail: z.string().trim().max(200).email(),
  companyName: z.string().trim().min(1).max(100),
  message: z.string().trim().min(5).max(3000),
});

publicContactRouter.post("/", async (req, res) => {
  const tooMany = () => res.status(429).json({ error: "Too many messages from this device — please try again in a few minutes.", code: "RATE_LIMITED" });
  if (contactTryLimiter.hit(clientIp(req))) return tooMany();
  const parsed = contactSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  if (contactLimiter.hit(clientIp(req))) return tooMany();

  const saved = await prisma.contactMessage.create({ data: parsed.data });
  res.status(201).json({ ok: true, id: saved.id });
});
