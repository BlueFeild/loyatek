import { AppError } from "../../core/errors";
import type { AgentInput, AgentResponder, CleanAgentReply } from "./agent-types";
import type { BusinessContext, CopyBrief, CopyGenerator, CopyResult } from "./copy-generator";
import type { IdeaGenerator, IdeasBrief, IdeasResult } from "./ideas-types";
import type { AccountAuditor, AuditInput, AuditMetrics, AuditReport, GeneratedMedia, ImageBrief, ImageGenerator } from "./media-types";

// "لو واحد وقف، التاني يشتغل بداله": بنجرّب المزوّد الأساسي، ولو وقع لسبب من ناحيته
// (مزحوم 429 / عطل 5xx / مش متفعّل / مهلة) بنجرّب البديل. رفض المحتوى (422) أو مدخلات غلط (400) مابنحوّلهمش.
// الرصيد بيتخصم مرة واحدة بس في الخدمة (chargeFor)، فالتحويل مابيخصمش مرتين.
export function shouldFallBack(err: unknown): boolean {
  if (err instanceof AppError) return err.status === 429 || err.status >= 500;
  return true; // خطأ مش متوقع = نجرب البديل
}

async function tryBoth<T>(primary: () => Promise<T>, secondary: () => Promise<T>, label: string): Promise<T> {
  try {
    return await primary();
  } catch (err) {
    if (!shouldFallBack(err)) throw err;
    console.warn(`[ai-fallback] ${label}: primary failed (${err instanceof AppError ? err.code : "error"}), trying the backup provider`);
    return secondary();
  }
}

export class FallbackCopyGenerator implements CopyGenerator {
  readonly model: string;
  constructor(private readonly a: CopyGenerator, private readonly b: CopyGenerator) {
    this.model = a.model;
  }
  generate(brief: CopyBrief, business: BusinessContext): Promise<CopyResult> {
    return tryBoth(() => this.a.generate(brief, business), () => this.b.generate(brief, business), "writing");
  }
}

export class FallbackAgentResponder implements AgentResponder {
  readonly model: string;
  constructor(private readonly a: AgentResponder, private readonly b: AgentResponder) {
    this.model = a.model;
  }
  reply(input: AgentInput): Promise<CleanAgentReply> {
    return tryBoth(() => this.a.reply(input), () => this.b.reply(input), "agent");
  }
}

export class FallbackIdeaGenerator implements IdeaGenerator {
  readonly model: string;
  constructor(private readonly a: IdeaGenerator, private readonly b: IdeaGenerator) {
    this.model = a.model;
  }
  generate(brief: IdeasBrief, business: BusinessContext): Promise<IdeasResult> {
    return tryBoth(() => this.a.generate(brief, business), () => this.b.generate(brief, business), "ideas");
  }
}

export class FallbackAccountAuditor implements AccountAuditor {
  readonly model: string;
  constructor(private readonly a: AccountAuditor, private readonly b: AccountAuditor) {
    this.model = a.model;
  }
  audit(input: AuditInput, metrics: AuditMetrics, business: BusinessContext): Promise<AuditReport> {
    return tryBoth(() => this.a.audit(input, metrics, business), () => this.b.audit(input, metrics, business), "audit");
  }
}

export class FallbackImageGenerator implements ImageGenerator {
  readonly model: string;
  constructor(private readonly a: ImageGenerator, private readonly b: ImageGenerator) {
    this.model = a.model;
  }
  generate(brief: ImageBrief, business: BusinessContext): Promise<GeneratedMedia> {
    return tryBoth(() => this.a.generate(brief, business), () => this.b.generate(brief, business), "image");
  }
}
