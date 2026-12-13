import { describe, expect, it } from "vitest";
import { CreditService } from "../modules/credits/credit.service";
import { IdeasService } from "../modules/ai/ideas.service";
import { FakeIdeaGenerator } from "../modules/ai/idea-generators";
import { MemoryCredits, MemoryGenerations, MemoryProfiles } from "./helpers/ai-memory-stores";
import { planDays, todayKey, upcomingOccasions } from "../modules/ai/ideas-calendar";
import { brandProfileInputSchema, buildBrandContext } from "../modules/ai/brand-profile";
import { buildCopyPrompt } from "../modules/ai/copywriter.prompts";
import { copyBriefSchema } from "../modules/ai/copy-generator";
import { buildIdeasPrompt } from "../modules/ai/ideas-types";
import { InsufficientCreditsError } from "../core/errors";

const NOW = () => new Date("2026-12-14T08:00:00Z");

function setup(balance = 5) {
  const store = new MemoryCredits({ a: { balance, isPlatformOwner: false } });
  const credits = new CreditService(store);
  const gen = new FakeIdeaGenerator();
  const gens = new MemoryGenerations();
  return { store, credits, gen, gens, svc: new IdeasService(gen, credits, gens, new MemoryProfiles(), NOW) };
}

describe("ideas calendar", () => {
  it("Qatar National Day + Ramadan + Eid by date", () => {
    const days = planDays("2026-12-14", 7);
    expect(days.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(days[4].occasions).toContain("Qatar National Day");
    expect(days[4].weekday).toBe("Friday");
    expect(planDays("2027-03-10", 1)[0].occasions).toContain("Eid al-Fitr (day 1)");
    expect(planDays("2027-02-08", 1)[0].occasions).toContain("Ramadan (day 1)");
    expect(upcomingOccasions("2026-12-14", 7, 30).map((o) => o.name)).toContain("New Year");
  });
  it("today uses Doha time", () => {
    expect(todayKey(new Date("2026-12-14T22:30:00Z"))).toBe("2026-12-15");
  });
});

describe("IdeasService", () => {
  it("7 ideas for 1 credit, dates from the server", async () => {
    const { svc, store, gens } = setup(5);
    const out = await svc.weekly("a", "u", { lang: "en", focus: "new coffee" });
    expect(out.ideas).toHaveLength(7);
    expect(out.ideas[4]).toMatchObject({ date: "2026-12-18", occasion: "Qatar National Day", type: "occasion" });
    expect(out.creditsUsed).toBe(1);
    expect(out.balance).toBe(4);
    expect(store.log.filter((l) => l.reason === "AI_IDEAS")).toHaveLength(1);
    expect((await gens.recent("a", "ideas")).length).toBe(1);
  });
  it("refunds when the AI fails", async () => {
    const { svc, gen, store } = setup(5);
    gen.failNext = new Error("boom");
    await expect(svc.weekly("a", "u", { lang: "en" })).rejects.toThrow("boom");
    const net = store.log.filter((l) => l.refId).reduce((s, l) => s + l.amount, 0);
    expect(net).toBe(0);
  });
  it("no credits = refused before calling the AI", async () => {
    const { svc, gen } = setup(0);
    await expect(svc.weekly("a", "u", { lang: "ar" })).rejects.toBeInstanceOf(InsufficientCreditsError);
    expect(gen.calls).toHaveLength(0);
  });
});

describe("brand profile context", () => {
  it("only real prices + validation", () => {
    const text = buildBrandContext({ name: "Doha Cafe", about: "Specialty coffee", audience: "Families in Doha", keywords: "fresh, local", tone: "friendly", dialect: "qatari", logoDataUrl: null, colors: ["#0284c7"], links: { menu: "https://x.co/menu/doha" } }, [{ name: "Latte", price: "QAR 18.00", source: "menu" }]);
    expect(text).toContain("Latte: QAR 18.00");
    expect(text).toContain("never invent");
    expect(buildBrandContext(null, [])).toBe("");
    expect(brandProfileInputSchema.safeParse({ name: "X", colors: ["red"] }).success).toBe(false);
    expect(brandProfileInputSchema.safeParse({ name: "X", links: { website: "javascript:alert(1)" } }).success).toBe(false);
    expect(brandProfileInputSchema.safeParse({ name: "X", logoDataUrl: "data:image/svg+xml;base64,AAA" }).success).toBe(false);
    const brief = copyBriefSchema.parse({ kind: "caption", topic: "coffee" });
    expect(buildCopyPrompt(brief, { name: "Doha Cafe", industry: "HOSPITALITY", brand: text })).toContain("About the business");
    expect(buildIdeasPrompt({ days: planDays("2026-12-14", 7), upcoming: [], lang: "en" }, { name: "Doha Cafe", industry: "X" })).toContain("2026-12-18 (Friday) — occasion: Qatar National Day");
  });
});
