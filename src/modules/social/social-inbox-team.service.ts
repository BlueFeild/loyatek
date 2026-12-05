import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import type { InboxEvent, InboxKind } from "./social-types";

// صندوق السوشيال للفريق (2027-01-02): الردود الجاهزة + إسناد المحادثة لموظف + حالتها (مفتوحة / خلصت)
// + إشعار واحد لكل "دفعة" رسايل جديدة (زي الواتساب: أول رسالة بعد ما كل حاجة اتقرت)

export const THREAD_STATUSES = ["open", "done"] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const SAVED_REPLY_LIMITS = { max: 100, shortcutMax: 30, textMax: 1000 } as const;

export interface ThreadState {
  status: ThreadStatus;
  assignedToUserId: string | null;
}

export interface ThreadKeyRef {
  accountId: string;
  kind: InboxKind;
  threadKey: string;
}

export interface SavedReplyRow {
  id: string;
  shortcut: string;
  text: string;
}

export interface InboxTeamStore {
  states(tenantId: string): Promise<Map<string, ThreadState>>;
  threadExists(tenantId: string, ref: ThreadKeyRef): Promise<boolean>;
  setState(tenantId: string, ref: ThreadKeyRef, patch: Partial<ThreadState>): Promise<ThreadState>;
  // رسالة جديدة على محادثة "خلصت" ← ترجع مفتوحة
  reopen(tenantId: string, ref: ThreadKeyRef): Promise<void>;
  activeUser(tenantId: string, userId: string): Promise<{ id: string; name: string | null } | null>;
  unreadIn(tenantId: string, ref: ThreadKeyRef): Promise<number>;
  unreadThreads(tenantId: string): Promise<number>;
  notify(tenantId: string, n: { title: string; body: string; link: string }): Promise<void>;
  listReplies(tenantId: string): Promise<SavedReplyRow[]>;
  countReplies(tenantId: string): Promise<number>;
  createReply(tenantId: string, r: { shortcut: string; text: string }): Promise<SavedReplyRow>;
  updateReply(tenantId: string, id: string, r: { shortcut?: string; text?: string }): Promise<SavedReplyRow | null>;
  deleteReply(tenantId: string, id: string): Promise<boolean>;
}

export const threadId = (r: ThreadKeyRef) => `${r.accountId}|${r.kind}|${r.threadKey}`;

// الاختصار: حروف وأرقام بس (من غير "/")، صغير
export function normalizeShortcut(raw: string): string {
  const s = raw.trim().replace(/^\/+/, "").toLowerCase();
  if (!s) throw new ValidationError("Give the reply a short name (like hours).");
  if (s.length > SAVED_REPLY_LIMITS.shortcutMax) throw new ValidationError(`The short name can be up to ${SAVED_REPLY_LIMITS.shortcutMax} letters.`);
  if (!/^[\p{L}\p{N}_-]+$/u.test(s)) throw new ValidationError("The short name can only have letters, numbers, - and _ (no spaces).");
  return s;
}

function cleanText(raw: string): string {
  const t = raw.trim();
  if (!t) throw new ValidationError("Write the reply text.");
  if (t.length > SAVED_REPLY_LIMITS.textMax) throw new ValidationError(`The reply can be up to ${SAVED_REPLY_LIMITS.textMax} letters.`);
  return t;
}

// الاسم في الإشعار
function who(e: InboxEvent) {
  return e.authorName?.trim() || "a customer";
}
const preview = (text: string) => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

export interface DecoratedFilter {
  userId: string;
  mine?: boolean;
  status?: ThreadStatus;
}

export class SocialInboxTeamService {
  constructor(private readonly store: InboxTeamStore) {}

  // يضيف الحالة والموظف لكل محادثة + فلتر "بتوعي" / مفتوحة / خلصت
  async decorate<T extends ThreadKeyRef>(tenantId: string, threads: T[], f: DecoratedFilter) {
    const states = await this.store.states(tenantId);
    return threads
      .map((t) => {
        const s = states.get(threadId(t));
        return { ...t, status: s?.status ?? ("open" as ThreadStatus), assignedToUserId: s?.assignedToUserId ?? null };
      })
      .filter((t) => (f.mine ? t.assignedToUserId === f.userId : true) && (f.status ? t.status === f.status : true));
  }

  async update(tenantId: string, ref: ThreadKeyRef, patch: { status?: ThreadStatus; assignedToUserId?: string | null }) {
    if (!(await this.store.threadExists(tenantId, ref))) throw new NotFoundError("Conversation not found");
    if (patch.assignedToUserId) {
      // الموظف لازم يكون من نفس الشركة وشغال
      const u = await this.store.activeUser(tenantId, patch.assignedToUserId);
      if (!u) throw new AppError(400, "USER_NOT_IN_COMPANY", "That person isn't on your team.");
    }
    return this.store.setState(tenantId, ref, patch);
  }

  async unread(tenantId: string, messages: number) {
    return { unread: messages, threads: await this.store.unreadThreads(tenantId) };
  }

  // بعد تسجيل رسايل/تعليقات جديدة من العملاء: نرجّع "خلصت" مفتوحة + إشعار واحد لو المحادثة كانت كلها مقرية
  async afterInbound(tenantId: string, accountId: string, platform: string, fresh: InboxEvent[]) {
    const byThread = new Map<string, InboxEvent[]>();
    for (const e of fresh) {
      if (e.direction !== "IN") continue;
      const k = threadId({ accountId, kind: e.kind, threadKey: e.threadKey });
      byThread.set(k, [...(byThread.get(k) ?? []), e]);
    }
    let notified = 0;
    for (const list of byThread.values()) {
      const first = list[0];
      const ref = { accountId, kind: first.kind, threadKey: first.threadKey };
      await this.store.reopen(tenantId, ref);
      // كل الرسايل اللي ماتقريتش في المحادثة = الجديدة بس ← قبلها كانت مقرية ← إشعار
      const unread = await this.store.unreadIn(tenantId, ref);
      if (unread > list.length) continue;
      const net = platform === "INSTAGRAM" ? "Instagram" : "Facebook";
      const last = list[list.length - 1];
      await this.store.notify(tenantId, {
        title: first.kind === "DM" ? `New ${net} message from ${who(first)}` : `New ${net} comment from ${who(first)}`,
        body: preview(last.text || "(photo / file)"),
        link: `/social?tool=inbox&thread=${encodeURIComponent(threadId(ref))}`,
      });
      notified++;
    }
    return notified;
  }

  // ---------- الردود الجاهزة ----------
  listReplies(tenantId: string) {
    return this.store.listReplies(tenantId);
  }

  async createReply(tenantId: string, input: { shortcut: string; text: string }) {
    const shortcut = normalizeShortcut(input.shortcut);
    const text = cleanText(input.text);
    if ((await this.store.countReplies(tenantId)) >= SAVED_REPLY_LIMITS.max) throw new ValidationError(`You can keep up to ${SAVED_REPLY_LIMITS.max} ready replies.`);
    try {
      return await this.store.createReply(tenantId, { shortcut, text });
    } catch (err) {
      if ((err as { code?: string })?.code === "P2002") throw new AppError(409, "SHORTCUT_TAKEN", `You already have a reply called /${shortcut}.`);
      throw err;
    }
  }

  async updateReply(tenantId: string, id: string, input: { shortcut?: string; text?: string }) {
    const patch: { shortcut?: string; text?: string } = {};
    if (input.shortcut !== undefined) patch.shortcut = normalizeShortcut(input.shortcut);
    if (input.text !== undefined) patch.text = cleanText(input.text);
    try {
      const r = await this.store.updateReply(tenantId, id, patch);
      if (!r) throw new NotFoundError("Reply not found");
      return r;
    } catch (err) {
      if ((err as { code?: string })?.code === "P2002") throw new AppError(409, "SHORTCUT_TAKEN", `You already have a reply called /${patch.shortcut}.`);
      throw err;
    }
  }

  async deleteReply(tenantId: string, id: string) {
    if (!(await this.store.deleteReply(tenantId, id))) throw new NotFoundError("Reply not found");
    return { ok: true };
  }
}
