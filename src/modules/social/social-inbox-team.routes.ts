import { z } from "zod";
import { Router } from "express";
import { requireRole } from "../../middleware/auth";
import { zodMessage } from "../../utils/validation";
import { socialInboxTeam } from "./social-inbox-team.wiring";
import { THREAD_STATUSES } from "./social-inbox-team.service";

// /api/social/inbox/... للفريق (جوه socialRouter بعد requireAuth + requireSocial)
export const inboxTeamRouter = Router();
const canWrite = requireRole("OWNER", "ADMIN", "MANAGER");

const refSchema = z.object({
  accountId: z.string().uuid(),
  kind: z.enum(["COMMENT", "DM"]),
  threadKey: z.string().min(1).max(200),
});
const stateSchema = refSchema.extend({
  status: z.enum(THREAD_STATUSES).optional(),
  assignedToUserId: z.string().uuid().nullable().optional(),
});
const replySchema = z.object({ shortcut: z.string().max(40), text: z.string().max(1200) });
const replyPatchSchema = replySchema.partial();

// إسناد المحادثة / تعليمها "خلصت" - أي موظف يقدر يمسك محادثة أو يخلّصها
inboxTeamRouter.patch("/thread-state", async (req, res) => {
  const parsed = stateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const { status, assignedToUserId, ...ref } = parsed.data;
  res.json(await socialInboxTeam.update(req.auth!.tenantId, ref, { status, assignedToUserId }));
});

// الردود الجاهزة: الكل يشوف، المديرين يكتبوا
inboxTeamRouter.get("/replies", async (req, res) => {
  res.json(await socialInboxTeam.listReplies(req.auth!.tenantId));
});
inboxTeamRouter.post("/replies", canWrite, async (req, res) => {
  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.status(201).json(await socialInboxTeam.createReply(req.auth!.tenantId, parsed.data));
});
inboxTeamRouter.patch("/replies/:id", canWrite, async (req, res) => {
  const parsed = replyPatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  res.json(await socialInboxTeam.updateReply(req.auth!.tenantId, req.params.id, parsed.data));
});
inboxTeamRouter.delete("/replies/:id", canWrite, async (req, res) => {
  res.json(await socialInboxTeam.deleteReply(req.auth!.tenantId, req.params.id));
});
