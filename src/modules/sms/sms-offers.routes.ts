import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { hasModuleAccess, requireModule } from "../../middleware/module-access";
import { container } from "../../core/container";
import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import { zodMessage } from "../../utils/validation";
import { clientIp } from "../../utils/visitor-country";
import { envNumber, SlidingWindowLimiter } from "../../utils/rate-limit";
import { bypassesAccountChecks } from "../../utils/jwt";
import { DIALECTS } from "../ai/copy-generator";
import { OfferAudienceService, type OfferGroup } from "../whatsapp/offers";
import { smsLinks } from "./sms.module";
import { normalizePhone, SMS_PASTE_MAX } from "./sms-text";

// "ابعت عرض" في الـ SMS: مجموعات جاهزة (كل العملاء / اللي مجوش من شهرين) + الكاتب الذكي + الروابط المختصرة.
// الإرسال نفسه بيعدّي على حملات SmsService (نفس الخصم والاسترجاع) - هنا بس الجمهور والنص واللينكات
export const smsOffersRouter = Router();
smsOffersRouter.use(requireAuth, requireModule("sms"));
const canSend = requireRole("OWNER", "ADMIN", "MANAGER");
const audiences = new OfferAudienceService(prisma);

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw new ValidationError(zodMessage(r.error));
  return r.data;
}

async function aiAvailable(auth: Parameters<typeof bypassesAccountChecks>[0] & { tenantId: string }) {
  return bypassesAccountChecks(auth) || (await hasModuleAccess(auth.tenantId, "ai"));
}

// المجموعات + هل الكاتب الذكي متاح
smsOffersRouter.get("/summary", async (req, res) => {
  const [groups, ai] = await Promise.all([audiences.summary(req.auth!.tenantId), aiAvailable(req.auth!)]);
  res.json({ ...groups, aiAvailable: ai });
});

// فكرة التاجر ← رسالة SMS قصيرة (1 رصيد ذكاء اصطناعي) - لازم اشتراك AI Studio
const writeSchema = z.object({
  idea: z.string().trim().min(3, "Write your idea in a few words").max(300),
  dialect: z.enum(DIALECTS).default("qatari"),
});
smsOffersRouter.post("/write", canSend, async (req, res) => {
  const { idea, dialect } = parse(writeSchema, req.body);
  if (!(await aiAvailable(req.auth!))) {
    throw new AppError(403, "AI_NOT_SUBSCRIBED", "Writing with AI needs the AI Studio subscription — you can write the message yourself.");
  }
  const r = await container.copywriterService.write(req.auth!.tenantId, req.auth!.userId ?? null, {
    kind: "sms",
    dialect,
    tone: "friendly",
    platform: "any",
    topic: idea,
    details:
      "An SMS offer sent to many customers. VERY short: max 140 characters in English or 65 characters in Arabic, no emojis, no hashtags, no links, no prices or dates the merchant did not write, no greeting with a name.",
    variants: 1,
  });
  res.json({ text: r.variants[0]?.text ?? "", balance: r.balance });
});

// الحملة تاخد مجموعة جاهزة كقايمة ثابتة (مسودة بس)
smsOffersRouter.post("/campaigns/:id/group", canSend, async (req, res) => {
  const { group } = parse(z.object({ group: z.enum(["all", "inactive"]) }), req.body);
  const tenantId = req.auth!.tenantId;
  const own = await prisma.smsCampaign.findFirst({ where: { id: req.params.id, tenantId }, select: { status: true } });
  if (!own) throw new NotFoundError("Campaign not found");
  const people = (await audiences.people(tenantId, group as OfferGroup))
    .map((p) => ({ phone: normalizePhone(p.phone), name: p.name === "Customer" ? "" : p.name }))
    .filter((p): p is { phone: string; name: string } => !!p.phone)
    .slice(0, SMS_PASTE_MAX);
  if (people.length === 0) {
    throw new ValidationError(group === "inactive" ? "Nobody fits this group yet." : "You have no contacts yet — paste some numbers instead.");
  }
  const r = await prisma.smsCampaign.updateMany({ where: { id: req.params.id, tenantId, status: "DRAFT" }, data: { recipients: people, audienceTags: [] } });
  if (r.count === 0) throw new NotFoundError("Campaign not found (or it's no longer a draft).");
  res.json({ ok: true, recipientCount: people.length });
});

// تشغيل/إيقاف الروابط المختصرة لحملة (مسودة)
smsOffersRouter.post("/campaigns/:id/links", canSend, async (req, res) => {
  const { shorten } = parse(z.object({ shorten: z.boolean() }), req.body);
  const r = await smsLinks.setForCampaign(req.auth!.tenantId, req.params.id, shorten);
  if (!r) throw new NotFoundError("Campaign not found");
  if (r.locked) throw new AppError(409, "CAMPAIGN_LOCKED", "Only draft campaigns can be changed.");
  res.json({ links: r.links });
});

smsOffersRouter.get("/campaigns/:id/clicks", async (req, res) => {
  const r = await smsLinks.clicks(req.auth!.tenantId, req.params.id);
  if (!r) throw new NotFoundError("Campaign not found");
  res.json(r);
});

// ---------- عام: /s/<code>/<rk> ← اللينك الأصلي ----------
// العدّ بحد لكل IP (اللي بيضغط كتير جدًا بيتحوّل عادي بس ضغطاته متتحسبش، وفوق الحد الكبير 429)
const countLimiter = new SlidingWindowLimiter(envNumber("SMS_LINK_CLICKS_PER_10MIN", 60), 10 * 60_000);
const hardLimiter = new SlidingWindowLimiter(envNumber("SMS_LINK_HITS_PER_10MIN", 600), 10 * 60_000);

export const shortLinkRouter = Router();
const notFoundPage = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Link not found</title><body style="font-family:system-ui;text-align:center;padding:60px 16px;color:#0f172a"><h1>Link not found</h1><p>This link is no longer available.</p></body>`;

shortLinkRouter.get(["/:code", "/:code/:rk"], async (req, res) => {
  const ip = clientIp(req);
  if (hardLimiter.hit(ip)) return res.status(429).type("text/plain").send("Too many requests — try again in a few minutes.");
  const count = !countLimiter.hit(ip) && !/bot|crawl|spider|preview|facebookexternalhit|whatsapp/i.test(req.get("user-agent") ?? "");
  const url = await smsLinks.resolve(String(req.params.code), req.params.rk ? String(req.params.rk) : undefined, count);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (!url) return res.status(404).type("html").send(notFoundPage);
  res.redirect(302, url);
});
