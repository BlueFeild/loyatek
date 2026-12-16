import { describe, expect, it } from "vitest";
import { SocialReportService } from "../modules/social/social-report.service";
import type { ReportStore } from "../modules/social/social-report.repository";

// OPS-R-24: إيميل التقرير الشهري اللي فشل مايضيعش في صمت
function setup(day: number, send: (to: string) => Promise<{ ok: boolean; error?: string }>) {
  const log: string[] = [];
  const store = {
    dueMonthly: async () => [{ tenantId: "t1", shareToken: "x", recipients: ["a@x.co", "b@x.co"], brand: "B" }],
    claimMonthly: async () => (log.push("claim"), true),
    releaseMonthly: async () => void log.push("release"),
  } as unknown as ReportStore;
  const svc = new SocialReportService(store, { frontendBaseUrl: () => "https://x.co", sendEmail: send, now: () => new Date(Date.UTC(2026, 11, day)) });
  return { svc, log };
}

describe("monthly report email", () => {
  it("keeps the month open when no email went out", async () => {
    const { svc, log } = setup(1, async () => ({ ok: false, error: "down" }));
    expect((await svc.sendMonthly()).sent).toBe(0);
    expect(log).toEqual(["claim", "release"]);
  });
  it("does not resend when at least one recipient got it", async () => {
    const { svc, log } = setup(1, async (to) => ({ ok: to === "a@x.co" }));
    expect((await svc.sendMonthly()).sent).toBe(1);
    expect(log).toEqual(["claim"]);
  });
  it("stops retrying after the third day", async () => {
    const { svc, log } = setup(4, async () => ({ ok: false }));
    await svc.sendMonthly();
    expect(log).toEqual(["claim"]);
  });
});
