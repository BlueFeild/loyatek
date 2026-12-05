import { describe, expect, it } from "vitest";
import { SocialInboxTeamService, normalizeShortcut, threadId, type InboxTeamStore, type ThreadKeyRef, type ThreadState } from "../modules/social/social-inbox-team.service";
import { adResults, presetDaily, presetDailies } from "../modules/social/ads-presets";
import type { InboxEvent } from "../modules/social/social-types";

function memStore() {
  const states = new Map<string, ThreadState>();
  const unread = new Map<string, number>();
  const notes: { title: string }[] = [];
  const users = new Set(["u1"]);
  const replies: { id: string; shortcut: string; text: string }[] = [];
  const store: InboxTeamStore = {
    states: async () => new Map(states),
    threadExists: async (_t, r) => unread.has(threadId(r)) || states.has(threadId(r)),
    setState: async (_t, r, p) => {
      const cur = states.get(threadId(r)) ?? { status: "open", assignedToUserId: null };
      const next = { ...cur, ...p } as ThreadState;
      states.set(threadId(r), next);
      return next;
    },
    reopen: async (_t, r) => {
      const s = states.get(threadId(r));
      if (s?.status === "done") s.status = "open";
    },
    activeUser: async (_t, id) => (users.has(id) ? { id, name: "A" } : null),
    unreadIn: async (_t, r) => unread.get(threadId(r)) ?? 0,
    unreadThreads: async () => [...unread.values()].filter((n) => n > 0).length,
    notify: async (_t, n) => void notes.push(n),
    listReplies: async () => replies,
    countReplies: async () => replies.length,
    createReply: async (_t, r) => {
      if (replies.some((x) => x.shortcut === r.shortcut)) throw Object.assign(new Error("dup"), { code: "P2002" });
      const row = { id: String(replies.length + 1), ...r };
      replies.push(row);
      return row;
    },
    updateReply: async () => null,
    deleteReply: async () => false,
  };
  return { store, states, unread, notes };
}

const ev = (threadKey: string, kind: "DM" | "COMMENT" = "DM"): InboxEvent => ({
  platform: "FACEBOOK", accountExternalId: "p", kind, direction: "IN", externalId: threadKey + Math.random(), threadKey,
  parentExternalId: null, postExternalId: null, postCaption: null, authorId: "a", authorName: "Sara", text: "hi", createdAt: new Date(),
});

describe("social inbox team", () => {
  it("notifies once per unread burst and reopens done threads", async () => {
    const m = memStore();
    const svc = new SocialInboxTeamService(m.store);
    const ref: ThreadKeyRef = { accountId: "acc", kind: "DM", threadKey: "t1" };
    m.states.set(threadId(ref), { status: "done", assignedToUserId: null });
    m.unread.set(threadId(ref), 1);
    expect(await svc.afterInbound("ten", "acc", "FACEBOOK", [ev("t1")])).toBe(1);
    expect(m.states.get(threadId(ref))!.status).toBe("open");
    m.unread.set(threadId(ref), 2); // الرسالة الأولى لسه ماتقريتش
    expect(await svc.afterInbound("ten", "acc", "FACEBOOK", [ev("t1")])).toBe(0);
    expect(m.notes).toHaveLength(1);
    expect(m.notes[0].title).toBe("New Facebook message from Sara");
  });

  it("refuses assigning someone outside the company", async () => {
    const m = memStore();
    m.unread.set("acc|DM|t1", 0);
    const svc = new SocialInboxTeamService(m.store);
    await expect(svc.update("ten", { accountId: "acc", kind: "DM", threadKey: "t1" }, { assignedToUserId: "other" })).rejects.toMatchObject({ status: 400 });
    expect((await svc.update("ten", { accountId: "acc", kind: "DM", threadKey: "t1" }, { assignedToUserId: "u1" })).assignedToUserId).toBe("u1");
    const list = await svc.decorate("ten", [{ accountId: "acc", kind: "DM" as const, threadKey: "t1" }, { accountId: "acc", kind: "DM" as const, threadKey: "t2" }], { userId: "u1", mine: true });
    expect(list.map((t) => t.threadKey)).toEqual(["t1"]);
  });

  it("saved replies: shortcut rules + duplicate", async () => {
    expect(normalizeShortcut("/Hours")).toBe("hours");
    expect(() => normalizeShortcut("two words")).toThrow();
    const svc = new SocialInboxTeamService(memStore().store);
    await svc.createReply("t", { shortcut: "hours", text: "9-5" });
    await expect(svc.createReply("t", { shortcut: "HOURS", text: "x" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("simple ads", () => {
  it("budget presets stay inside the platform limits", () => {
    expect(presetDailies(3.64, { min: 3.64, max: 364 })).toEqual({ small: 18, medium: 55, large: 145 });
    expect(presetDaily("large", 1, { min: 1, max: 20 })).toBe(20);
    expect(presetDaily("small", 1, { min: 8, max: 20 })).toBe(8);
  });

  it("results in plain numbers + advice", () => {
    const r = adResults({ objective: "WHATSAPP", spend: 36.4, reach: 4000, impressions: 9000, clicks: 50, engagements: 80, conversations: 7 }, 3.64);
    expect(r).toMatchObject({ spent: 36.4, spentUsd: 10, action: "messages", actions: 7, costPerAction: 5.2, costPerActionUsd: 1.43, advice: "good" });
    expect(adResults({ objective: "REACH", spend: 2, reach: 100, impressions: 120, clicks: 0, engagements: 0, conversations: 0 }, 1).advice).toBe("too_early");
    expect(adResults({ objective: "ENGAGEMENT", spend: 20, reach: 9000, impressions: 20000, clicks: 0, engagements: 40, conversations: 0 }, 1).advice).toBe("better_photo");
  });
});
