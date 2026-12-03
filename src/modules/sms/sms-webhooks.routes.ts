import express, { Router, type Request, type Response } from "express";
import { prisma } from "../../config/db";
import { mapTwilioStatus, smsOptIntent, statusesBelow, validTwilioSignature } from "./sms-twilio-webhook";
import { twilioInboundUrl, twilioStatusUrl } from "./sms-provider";
import { applySmsOptIntent } from "./sms-opt-out";

// webhooks عامة من Twilio (2026-12-03): تقارير التوصيل + الرسايل الجاية (STOP / START).
// كل طلب لازم يبقى موقّع بـ TWILIO_AUTH_TOKEN - غير كده 403 ومابنلمسش حاجة
export const publicSmsTwilioRouter = Router();
publicSmsTwilioRouter.use(express.urlencoded({ extended: false, limit: "64kb" }));

function params(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((req.body ?? {}) as Record<string, unknown>)) out[k] = Array.isArray(v) ? String(v[0] ?? "") : String(v ?? "");
  return out;
}

function verified(req: Request, res: Response, url: string): Record<string, string> | null {
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!token) {
    res.status(503).json({ error: "SMS delivery reports aren't set up on the server." });
    return null;
  }
  const p = params(req);
  if (!validTwilioSignature(token, url, p, req.get("x-twilio-signature"))) {
    console.warn("[sms-webhook] rejected: bad Twilio signature");
    res.status(403).json({ error: "Bad signature" });
    return null;
  }
  return p;
}

// Twilio StatusCallback: queued → sent → delivered | undelivered | failed. بنمشي لقدّام بس
publicSmsTwilioRouter.post("/status", async (req, res) => {
  const p = verified(req, res, twilioStatusUrl());
  if (!p) return;
  const sid = p.MessageSid || p.SmsSid;
  const to = mapTwilioStatus(p.MessageStatus || p.SmsStatus);
  if (sid && to) {
    const code = p.ErrorCode ? String(p.ErrorCode).slice(0, 20) : null;
    await prisma.smsMessage.updateMany({
      where: { providerId: sid, status: { in: statusesBelow(to) } },
      data: {
        status: to,
        ...(to === "DELIVERED" ? { deliveredAt: new Date() } : {}),
        ...(to === "FAILED" ? { errorCode: code, error: `Not delivered by the phone network${code ? ` (Twilio code ${code})` : ""}` } : {}),
      },
    });
  }
  res.status(204).end();
});

// رسالة SMS جاية لرقمنا: STOP / إلغاء = يتوقف، START / اشتراك = يرجع. أي كلام تاني بنتجاهله
publicSmsTwilioRouter.post("/inbound", async (req, res) => {
  const p = verified(req, res, twilioInboundUrl());
  if (!p) return;
  const intent = smsOptIntent(p.Body || "");
  if (intent && p.From) {
    const r = await applySmsOptIntent(p.From, intent);
    console.log(`[sms-webhook] ${intent === "OUT" ? "STOP" : "START"} from a customer → ${r.tenants} compan${r.tenants === 1 ? "y" : "ies"}`);
  }
  // رد فاضي: Twilio نفسه بيرد على STOP/START برسالته الافتراضية
  res.type("text/xml").send("<Response></Response>");
});
