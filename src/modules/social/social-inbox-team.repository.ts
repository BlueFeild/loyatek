import { PrismaClient } from "@prisma/client";
import type { InboxTeamStore, SavedReplyRow, ThreadKeyRef, ThreadState, ThreadStatus } from "./social-inbox-team.service";
import { threadId } from "./social-inbox-team.service";

// تخزين صندوق السوشيال للفريق (Prisma). كل استعلام مقفول على الشركة (tenantId)
export class PrismaInboxTeamRepository implements InboxTeamStore {
  constructor(private readonly db: PrismaClient) {}

  async states(tenantId: string) {
    const rows = await this.db.socialThread.findMany({ where: { tenantId }, select: { accountId: true, kind: true, threadKey: true, status: true, assignedToUserId: true } });
    return new Map<string, ThreadState>(rows.map((r) => [threadId({ accountId: r.accountId, kind: r.kind as ThreadKeyRef["kind"], threadKey: r.threadKey }), { status: r.status as ThreadStatus, assignedToUserId: r.assignedToUserId }]));
  }

  async threadExists(tenantId: string, ref: ThreadKeyRef) {
    const m = await this.db.socialMessage.findFirst({ where: { tenantId, accountId: ref.accountId, kind: ref.kind, threadKey: ref.threadKey }, select: { id: true } });
    return Boolean(m);
  }

  async setState(tenantId: string, ref: ThreadKeyRef, patch: Partial<ThreadState>) {
    const data = {
      ...(patch.status !== undefined ? { status: patch.status, doneAt: patch.status === "done" ? new Date() : null } : {}),
      ...(patch.assignedToUserId !== undefined ? { assignedToUserId: patch.assignedToUserId } : {}),
    };
    const r = await this.db.socialThread.upsert({
      where: { accountId_kind_threadKey: { accountId: ref.accountId, kind: ref.kind, threadKey: ref.threadKey } },
      create: { tenantId, accountId: ref.accountId, kind: ref.kind, threadKey: ref.threadKey, ...data },
      update: data,
      select: { status: true, assignedToUserId: true, tenantId: true },
    });
    return { status: r.status as ThreadStatus, assignedToUserId: r.assignedToUserId };
  }

  async reopen(tenantId: string, ref: ThreadKeyRef) {
    await this.db.socialThread.updateMany({ where: { tenantId, accountId: ref.accountId, kind: ref.kind, threadKey: ref.threadKey, status: "done" }, data: { status: "open", doneAt: null } });
  }

  activeUser(tenantId: string, userId: string) {
    return this.db.user.findFirst({ where: { id: userId, tenantId, isActive: true }, select: { id: true, name: true } });
  }

  unreadIn(tenantId: string, ref: ThreadKeyRef) {
    return this.db.socialMessage.count({ where: { tenantId, accountId: ref.accountId, kind: ref.kind, threadKey: ref.threadKey, direction: "IN", readAt: null } });
  }

  async unreadThreads(tenantId: string) {
    const rows = await this.db.socialMessage.groupBy({
      by: ["accountId", "kind", "threadKey"],
      where: { tenantId, direction: "IN", readAt: null, account: { status: { not: "DISCONNECTED" } } },
    });
    return rows.length;
  }

  async notify(tenantId: string, n: { title: string; body: string; link: string }) {
    // مباشرة (نوع SOCIAL_MESSAGE مش في قايمة createNotification) - الإشعار مش لازم يوقف استقبال الرسالة
    await this.db.notification.create({ data: { tenantId, type: "SOCIAL_MESSAGE", ...n } }).catch((err) => console.warn(`[social-inbox] notification failed: ${(err as Error)?.message}`));
  }

  listReplies(tenantId: string): Promise<SavedReplyRow[]> {
    return this.db.socialSavedReply.findMany({ where: { tenantId }, orderBy: { shortcut: "asc" }, select: { id: true, shortcut: true, text: true } });
  }

  countReplies(tenantId: string) {
    return this.db.socialSavedReply.count({ where: { tenantId } });
  }

  createReply(tenantId: string, r: { shortcut: string; text: string }) {
    return this.db.socialSavedReply.create({ data: { tenantId, ...r }, select: { id: true, shortcut: true, text: true } });
  }

  async updateReply(tenantId: string, id: string, r: { shortcut?: string; text?: string }) {
    const res = await this.db.socialSavedReply.updateMany({ where: { id, tenantId }, data: r });
    if (!res.count) return null;
    return this.db.socialSavedReply.findFirst({ where: { id, tenantId }, select: { id: true, shortcut: true, text: true } });
  }

  async deleteReply(tenantId: string, id: string) {
    const r = await this.db.socialSavedReply.deleteMany({ where: { id, tenantId } });
    return r.count > 0;
  }
}
