import { randomUUID } from "crypto";
import { NotFoundError, ServiceUnavailableError, ValidationError } from "../../core/errors";
import { AI_COSTS } from "../ai/ai-pricing";
import { customerWords, type AgentBusinessContext, type AgentShop, type AgentTurn } from "../ai/agent-types";
import { productLine } from "../store/store-agent.logic";
import type { CopyBrief, CopyGenerator } from "../ai/copy-generator";
import type { CreditService } from "../credits/credit.service";
import type { GenerationStore } from "../ai/ai-generation.repository";
import type { AiAgentStore } from "./ai-agent.repository";

// حقايق الشركة للكاتب: ملاحظات التاجر (قاعدة المعرفة) + الخدمات + المنيو + اللينكات الحقيقية
export function suggestFacts(b: AgentBusinessContext): string {
  const lines = [`Prices are in ${b.currency}.`];
  if (b.knowledge.trim()) lines.push(`Owner's notes (trusted facts):\n${b.knowledge.trim().slice(0, 4000)}`);
  if (b.services.length) lines.push(`Services: ${b.services.map((s) => (s.price ? `${s.name} (${s.price})` : s.name)).join("; ").slice(0, 1500)}`);
  if (b.menu.length) lines.push(`Menu: ${b.menu.map((m) => `${m.name} (${m.price})`).join("; ").slice(0, 2500)}`);
  if (b.store) {
    lines.push(`Online shop ${b.store.url}:\n${b.store.products.slice(0, 12).map(productLine).join("\n")}`.slice(0, 4000));
    if (b.store.delivery.length) lines.push(`Shop delivery: ${b.store.delivery.join("; ")}`.slice(0, 1000));
  }
  if (b.bookingHours) lines.push(`Booking hours: ${b.bookingHours}`);
  const links = [b.links.booking && `booking ${b.links.booking}`, b.links.menu && `menu ${b.links.menu}`].filter(Boolean);
  if (links.length) lines.push(`Links you may send: ${links.join(" , ")}`);
  return lines.join("\n");
}

// "اقتراح رد" في محادثات واتساب: 3 ردود بنقطة واحدة، والموظف هو اللي يبعت (مابيتبعتش لوحده)
export class ReplySuggestService {
  constructor(
    private readonly store: Pick<AiAgentStore, "settings" | "businessContext" | "history">,
    private readonly generator: CopyGenerator | null,
    private readonly credits: CreditService,
    private readonly log: Pick<GenerationStore, "create">,
    private readonly shop: AgentShop | null = null
  ) {}

  async suggest(tenantId: string, userId: string | null, rawPhone: string) {
    const generator = this.generator;
    if (!generator) throw new ServiceUnavailableError("AI writing isn't set up yet — please contact support.");
    const phone = rawPhone.replace(/\D/g, "");
    const history: AgentTurn[] = await this.store.history(tenantId, phone, 10);
    const lastIn = [...history].reverse().find((t) => t.from === "customer" && t.text.trim());
    if (!lastIn) throw new ValidationError("There's no customer message to reply to.");
    const settings = await this.store.settings(tenantId);
    const business = await this.store.businessContext(tenantId, settings);
    if (!business) throw new NotFoundError("Company not found");
    if (this.shop) business.store = await this.shop.info(tenantId, lastIn.text, customerWords(history), new Date()).catch(() => null);
    const brief: CopyBrief = {
      kind: "reply",
      dialect: settings.dialect === "auto" ? (/[؀-ۿ]/.test(lastIn.text) ? "msa" : "english") : settings.dialect,
      tone: "friendly",
      platform: "any",
      topic: lastIn.text.slice(0, 500),
      details: `This is a private WhatsApp chat.\nConversation so far:\n${history.slice(-8).map((t) => `${t.from === "customer" ? "Customer" : "Business"}: ${t.text.slice(0, 300)}`).join("\n")}`.slice(0, 2600),
      variants: 3,
    };
    const id = randomUUID();
    const cost = AI_COSTS.copy;
    const { result, balance } = await this.credits.chargeFor({ tenantId, cost, reason: "AI_COPY", userId, refId: id }, async () => {
      const out = await generator.generate(brief, { name: business.name, industry: business.industry, brand: suggestFacts(business) });
      await this.log.create({ id, tenantId, userId, tool: "reply", kind: "reply", input: brief, output: out, creditsUsed: cost, model: generator.model });
      return out;
    });
    return { suggestions: result.variants.map((v) => v.text), creditsUsed: cost, balance };
  }
}
