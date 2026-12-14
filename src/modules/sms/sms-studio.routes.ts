import { Router, type Response } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireRole } from "../../middleware/auth";
import { ValidationError } from "../../core/errors";
import { zodMessage } from "../../utils/validation";
import { smsService } from "./sms.module";
import { smsDashboard } from "./sms-dashboard.service";
import { OTP_PURPOSES } from "./sms-otp.logic";
import { SENDER_USAGES } from "./sms-sender.logic";
import { SMS_BODY_MAX } from "./sms-text";
import { senderRequestService, smsContactsService, smsOtpService } from "./sms-studio.wiring";

// راوترات صفحة الـ SMS الجديدة (تحقق zod بس، المنطق في الخدمات)
const canSend = requireRole("OWNER", "ADMIN", "MANAGER");
const canManage = requireRole("OWNER", "ADMIN");

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError(zodMessage(r.error));
  return r.data;
}

const otpSendSchema = z.object({ phone: z.string().trim().min(6).max(40), purpose: z.enum(OTP_PURPOSES).default("confirm_account"), lang: z.enum(["ar", "en"]).default("ar") });
const otpVerifySchema = z.object({ phone: z.string().trim().min(6).max(40), code: z.string().trim().min(4).max(12), purpose: z.enum(OTP_PURPOSES).optional() });
const dial = z.string().regex(/^[1-9]\d{0,3}$/, "Choose the default country").default("974");
const listText = z.string().min(1, "Paste some numbers first").max(400_000);
const tag = z.string().trim().max(30).optional();

function sendFile(res: Response, f: { data: Buffer; mime: string; name: string }) {
  res.setHeader("Content-Type", f.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(f.data);
}

// بيتركّب جوه smsRouter (يعني requireAuth + اشتراك SMS اتفحصوا)
export const smsStudioRouter = Router();

smsStudioRouter.get("/dashboard", async (req, res) => {
  res.json(await smsDashboard(prisma, req.auth!.tenantId));
});

// تجربة الكود من اللوحة (نفس خدمة الـ API بالظبط ونفس الخصم)
smsStudioRouter.post("/otp/send", canSend, async (req, res) => {
  res.json(await smsOtpService.send(req.auth!.tenantId, parse(otpSendSchema, req.body), req.auth!.userId));
});
smsStudioRouter.post("/otp/verify", canSend, async (req, res) => {
  res.json(await smsOtpService.verify(req.auth!.tenantId, parse(otpVerifySchema, req.body)));
});

smsStudioRouter.get("/sender-requests", async (req, res) => {
  res.json(await senderRequestService.list(req.auth!.tenantId));
});
const requestSchema = z.object({
  name: z.string().trim().min(1, "Write the sender name").max(11, "Sender name: 3–11 English letters, digits or spaces, with at least one letter."),
  companyName: z.string().trim().min(2, "Write the company name").max(120),
  crNumber: z.string().trim().min(2, "Write the commercial registration number").max(40),
  phone: z.string().trim().max(30).nullish(),
  usage: z.enum(SENDER_USAGES).default("both"),
  documentName: z.string().max(200).default("document"),
  documentBase64: z.string().min(1, "Please upload the registration document").max(7_200_000, "The file is too large (max 5 MB)."),
});
smsStudioRouter.post("/sender-requests", canManage, async (req, res) => {
  res.status(201).json(await senderRequestService.create(req.auth!.tenantId, parse(requestSchema, req.body)));
});
smsStudioRouter.get("/sender-requests/:id/document", canManage, async (req, res) => {
  sendFile(res, await senderRequestService.document(req.params.id, req.auth!.tenantId));
});
smsStudioRouter.post("/sender-requests/:id/use", canManage, async (req, res) => {
  res.json(await senderRequestService.use(req.auth!.tenantId, req.params.id));
});

smsStudioRouter.get("/contacts", async (req, res) => {
  const q = parse(z.object({ q: z.string().max(100).optional(), tag, page: z.coerce.number().int().min(1).max(10_000).default(1) }), req.query);
  res.json(await smsContactsService.list(req.auth!.tenantId, q));
});
smsStudioRouter.get("/contacts/numbers", canSend, async (req, res) => {
  res.json(await smsContactsService.numbers(req.auth!.tenantId, parse(z.object({ tag }), req.query).tag));
});
smsStudioRouter.get("/contacts/export.csv", canSend, async (req, res) => {
  const csv = await smsContactsService.exportCsv(req.auth!.tenantId, parse(z.object({ tag }), req.query).tag);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="sms-contacts.csv"');
  res.send(csv);
});
smsStudioRouter.post("/contacts/import", canSend, async (req, res) => {
  const d = parse(z.object({ text: listText, group: z.string().trim().min(1, "Write a group name").max(30), dial }), req.body);
  res.json(await smsContactsService.import(req.auth!.tenantId, d.text, d.group, d.dial));
});
smsStudioRouter.post("/contacts/check", canSend, async (req, res) => {
  const d = parse(z.object({ text: listText, dial }), req.body);
  res.json(await smsContactsService.check(req.auth!.tenantId, d.text, d.dial));
});
smsStudioRouter.delete("/contacts/:id", canSend, async (req, res) => {
  res.json(await smsContactsService.remove(req.auth!.tenantId, req.params.id));
});

// السوبر أدمن (جوه adminSmsRouter، قبل /:tenantId)
export const adminSenderRouter = Router();
adminSenderRouter.get("/", async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional() }), req.query);
  res.json(await senderRequestService.listAll(status));
});
adminSenderRouter.get("/:id/document", async (req, res) => {
  sendFile(res, await senderRequestService.document(req.params.id));
});
adminSenderRouter.post("/:id/decision", async (req, res) => {
  const d = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullish() }), req.body);
  res.json(await senderRequestService.decide(req.params.id, d.approve, d.note || null));
});

// الـ API العام لبرامج التاجر: /api/v1/sms/... (المفتاح والاشتراك اتفحصوا في public-api.routes.ts)
export const smsPublicApiRouter = Router();
smsPublicApiRouter.post("/otp/send", async (req, res) => {
  res.json(await smsOtpService.send(req.apiKey!.tenantId, parse(otpSendSchema, req.body)));
});
smsPublicApiRouter.post("/otp/verify", async (req, res) => {
  res.json(await smsOtpService.verify(req.apiKey!.tenantId, parse(otpVerifySchema, req.body)));
});
smsPublicApiRouter.post("/send", async (req, res) => {
  const d = parse(z.object({ phone: z.string().trim().min(6).max(40), message: z.string().min(1).max(SMS_BODY_MAX) }), req.body);
  res.json(await smsService.sendOne(req.apiKey!.tenantId, null, d.phone, d.message));
});
