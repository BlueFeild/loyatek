import { AppError, NotFoundError, ValidationError } from "../../core/errors";
import type { CampaignForSend, CampaignStore, CampaignTemplate, MetaConnection } from "./campaign.repository";
import type { CampaignGateway, SendResult } from "./campaign-gateway";
import { isShuttingDown, trackWork } from "../../utils/shutdown";
import { buildSendComponents, renderTemplatePreview, templateVarCount } from "./rich-templates";

export const CAMPAIGN_LIMITS = {
  concurrency: 5, // كام رسالة في نفس الوقت (Meta بتحدد معدل الإرسال)
  progressEvery: 10, // نحدّث العدّاد في قاعدة البيانات كل كام رسالة
  staleAfterMs: 15 * 60_000, // حملة SENDING من غير أي تقدم المدة دي ← FAILED (تتبعت تاني)
  minScheduleAheadMs: 60_000, // الجدولة لازم تكون بعد دقيقة على الأقل
  maxScheduleAheadMs: 90 * 24 * 3600_000, // ولحد 90 يوم
  dueBatch: 20, // كام حملة مجدولة نبدأها في كل لفّة
  approvalRecheckMs: 5 * 60_000, // "ابعتها أول ما ميتا توافق": نسأل ميتا تاني كل 5 دقايق
};

// رسالة "مستنيين موافقة ميتا" (الشاشة بتعرض الحملة المجدولة دي كـ "مستنية الموافقة")
export const WAITING_APPROVAL_NOTE = "WAITING_FOR_META_APPROVAL";

// الإرسال اتقطع في النص (السيرفر اتعاد تشغيله): التاجر بيدوس Send تاني ونكمّل الباقي بس
export const INTERRUPTED_NOTE = "Sending stopped before it finished. Press Send again to reach only the people who haven't received it yet.";

// Meta ماردتش في الوقت: مش "فشل" ومش "وصل" - مايتبعتلهمش تاني لوحدهم
export const unknownNote = (n: number) => `Meta didn't answer in time for ${n} ${n === 1 ? "person" : "people"}. The message may have arrived, so it isn't sent to them again automatically.`;

type Recipient = { phone: string; name: string };

type Outcome = "sent" | "unknown" | "failed";
const outcomeOf = (r: SendResult): Outcome => (r.ok ? "sent" : r.unknown ? "unknown" : "failed");

// كل اللي اتجهّز قبل الإرسال (نفس الفحوصات للإرسال دلوقتي وللجدولة)
type Checked = { conn: MetaConnection; campaign: CampaignForSend; tpl: CampaignTemplate | null; vars: number; recipients: Recipient[]; skipped: number };

// خطة الإرسال بعد التحضير: إزاي نبعت لكل مستلم
type Plan =
  | { kind: "VOICE"; mediaId: string }
  | { kind: "TEXT"; tpl: CampaignTemplate | null; vars: number; mediaIds: string[] };

// إرسال حملة واتساب: كل الفحوصات الأول (رد 400 واضح) ← قفل ذرّي (طلب تاني = 409) ←
// تحضير الصور/الصوت مرة واحدة ← رد 202 على طول ← الإرسال في الخلفية (5 في نفس الوقت)
// والعدّاد بيتحدث كل شوية، والحالة النهائية SENT (أو FAILED لو كله فشل)
export class CampaignSender {
  private readonly running = new Map<string, Promise<void>>();
  private readonly limits: typeof CAMPAIGN_LIMITS;

  constructor(
    private readonly store: CampaignStore,
    private readonly gateway: CampaignGateway,
    limits: Partial<typeof CAMPAIGN_LIMITS> = {}
  ) {
    this.limits = { ...CAMPAIGN_LIMITS, ...limits };
  }

  async start(tenantId: string, campaignId: string) {
    const { conn, campaign, tpl, vars, recipients, skipped } = await this.check(tenantId, campaignId);

    if (!(await this.store.claim(tenantId, campaign.id))) {
      throw new AppError(409, "CAMPAIGN_BUSY", "This campaign is already being sent or was already sent. Upload a new recipient list to send it again.");
    }
    let plan: Plan;
    try {
      plan = await this.prepare(conn, campaign, tpl, vars);
    } catch (err) {
      await this.store.release(campaign.id, campaign.status).catch(() => {});
      throw err;
    }

    // حملة اتقطعت (أو فشل جزء منها) = نكمّل: اللي وصلتهم مايتبعتلهمش تاني. مسودة / قايمة جديدة = إرسال جديد للكل
    const resuming = campaign.status === "FAILED" || (campaign.status === "SCHEDULED" && campaign.sentCount > 0);
    let already = { phones: new Set<string>(), sent: 0 };
    try {
      if (resuming) already = await this.store.alreadySent(campaign.id);
      else await this.store.newRound(campaign.id);
    } catch (err) {
      await this.store.release(campaign.id, campaign.status).catch(() => {});
      throw err;
    }
    const left = already.phones.size ? recipients.filter((r) => !already.phones.has(r.phone)) : recipients;

    const work = this.deliver(conn, { ...campaign, recipients: left }, plan, skipped, already.sent)
      .catch((err) => console.error(`[whatsapp] campaign ${campaign.id} crashed:`, err))
      .finally(() => this.running.delete(campaign.id));
    this.running.set(campaign.id, work);
    void trackWork(work);
    return { ok: true as const, status: "SENDING" as const, total: left.length, skipped };
  }

  // جدولة: نفس فحوصات الإرسال دلوقتي (عشان التاجر يعرف المشكلة قبل الميعاد مش بعده)
  // whenApproved = "ابعتها لوحدها أول ما ميتا توافق": القالب ممكن يكون لسه PENDING، والحملة بتستنى
  async schedule(tenantId: string, campaignId: string, at: Date, now = new Date(), opts: { whenApproved?: boolean } = {}) {
    if (opts.whenApproved && at.getTime() < now.getTime() + this.limits.minScheduleAheadMs) at = new Date(now.getTime() + this.limits.minScheduleAheadMs + 1000);
    const ahead = at.getTime() - now.getTime();
    if (!Number.isFinite(ahead) || ahead < this.limits.minScheduleAheadMs) throw new ValidationError("Pick a time at least 1 minute from now.");
    if (ahead > this.limits.maxScheduleAheadMs) throw new ValidationError("Campaigns can be scheduled up to 90 days ahead.");
    const { recipients, skipped, tpl } = await this.check(tenantId, campaignId, Boolean(opts.whenApproved));
    if (!(await this.store.schedule(tenantId, campaignId, at))) {
      throw new AppError(409, "CAMPAIGN_BUSY", "This campaign is being sent or was already sent — it can't be scheduled.");
    }
    const waiting = Boolean(tpl && tpl.status !== "APPROVED");
    if (waiting) await this.store.postpone(campaignId, at, WAITING_APPROVAL_NOTE);
    return { ok: true as const, status: "SCHEDULED" as const, scheduledAt: at.toISOString(), total: recipients.length, skipped, waitingForApproval: waiting };
  }

  async unschedule(tenantId: string, campaignId: string) {
    if (!(await this.store.unschedule(tenantId, campaignId))) throw new AppError(409, "NOT_SCHEDULED", "This campaign isn't scheduled (it may already be sending).");
    return { ok: true as const, status: "DRAFT" as const };
  }

  // كل دقيقة (jobs/campaign-scheduler.ts): الحملات اللي جه ميعادها تبدأ. لو فشلت (القالب اترفض،
  // الربط اتشال، كل الناس ألغت الاشتراك) ← FAILED والسبب يبان للتاجر
  async runDue(now = new Date()) {
    // حملات علّقت في نص الإرسال (أي شركة) - قبل كده كانت بتفضل SENDING لحد ما التاجر يفتح الصفحة
    await this.expireStale(null).catch((err) => console.warn(`[whatsapp] stale campaigns check failed: ${(err as Error)?.message}`));
    const due = await this.store.dueScheduled(now, this.limits.dueBatch);
    let started = 0;
    let failed = 0;
    for (const d of due) {
      try {
        await this.start(d.tenantId, d.id);
        started++;
      } catch (err) {
        if (err instanceof AppError && err.code === "CAMPAIGN_BUSY") continue; // حد بدأها في نفس اللحظة
        // الرسالة لسه عند ميتا: نستنى ونسأل تاني بعد شوية (لو اترفضت ← FAILED تحت)
        if (err instanceof AppError && err.code === "TEMPLATE_PENDING") {
          await this.store.postpone(d.id, new Date(now.getTime() + this.limits.approvalRecheckMs), WAITING_APPROVAL_NOTE);
          continue;
        }
        failed++;
        await this.store.markFailed(d.id, err instanceof Error ? err.message : "Couldn't start the scheduled campaign");
      }
    }
    return { started, failed };
  }

  // الفحوصات + الجمهور النهائي (من غير اللي ألغوا الاشتراك ومن غير تكرار)
  private async check(tenantId: string, campaignId: string, allowPending = false): Promise<Checked> {
    const conn = await this.store.connection(tenantId);
    if (!conn) throw new ValidationError("Connect a real Meta WhatsApp Business API account in Settings before sending campaigns.");
    const campaign = await this.store.findForSend(tenantId, campaignId);
    if (!campaign) throw new NotFoundError("Campaign not found");
    if (campaign.unfinished) throw new ValidationError("This campaign is only saved. Open it with Edit, then press Launch.");
    if (campaign.kind === "TEXT" && !campaign.template && conn.realNumber) throw new ValidationError("Choose a message Meta approved for this campaign first.");
    const fromBook = campaign.audienceTags.length > 0;
    const listed = fromBook ? await this.store.audience(tenantId, campaign.audienceTags, campaign.audienceMatch) : campaign.recipients;
    if (listed.length === 0) {
      throw new ValidationError(fromBook ? "No subscribed contacts have these tags yet — add contacts or pick other tags." : "Upload a recipient list (Excel file) or pick contact tags before sending this campaign.");
    }
    const unique = new Map<string, Recipient>();
    for (const r of listed) if (r.phone && !unique.has(r.phone)) unique.set(r.phone, r);
    const optedOut = await this.store.optedOutAmong(tenantId, [...unique.keys()]);
    const recipients = [...unique.values()].filter((r) => !optedOut.has(r.phone));
    const skipped = listed.length - recipients.length;
    if (recipients.length === 0) throw new ValidationError("Everyone on this list has unsubscribed (replied STOP) — there's nobody left to send to.");
    if (campaign.kind === "VOICE" && !campaign.audioBase64) throw new ValidationError("This voice campaign has no recording attached.");
    const tpl = campaign.kind === "TEXT" ? await this.approvedTemplate(conn, campaign, allowPending) : null;
    const vars = tpl ? templateVarCount(tpl.bodyText) : 0;
    // {{1}} بيتملا باسم العميل - أكتر من فراغ واحد مش مدعوم في الحملات
    if (vars > 1) throw new ValidationError(`This template has ${vars} blanks — campaigns can fill only {{1}} (the customer's name). Use a template with at most one blank.`);
    return { conn, campaign, tpl, vars, recipients, skipped };
  }

  // قبل عرض الحملات: اللي علّقت (السيرفر اتعاد تشغيله وهي بتتبعت) ← FAILED
  expireStale(tenantId: string | null) {
    return this.store.expireStale(tenantId, new Date(Date.now() - this.limits.staleAfterMs), [...this.running.keys()], INTERRUPTED_NOTE);
  }

  // للاختبارات: نستنى كل الحملات اللي بتتبعت تخلص
  async whenIdle() {
    await Promise.all([...this.running.values()]);
  }

  // قالب الحملة لازم يكون معتمد. لو لسه PENDING عندنا نسأل Meta الأول (يمكن اتوافق عليه)
  private async approvedTemplate(conn: MetaConnection, campaign: CampaignForSend, allowPending = false): Promise<CampaignTemplate | null> {
    let tpl = campaign.template;
    if (!tpl) return null; // من غير قالب ← hello_world
    if (tpl.status === "PENDING" && tpl.metaTemplateId) {
      const check = await this.gateway.templateStatus(conn, tpl.metaTemplateId);
      if (check.ok && (check.status === "APPROVED" || check.status === "REJECTED")) {
        tpl = await this.store.setTemplateStatus(tpl.id, check.status, check.rejectionReason ?? null);
      }
    }
    if (tpl.status === "PENDING") {
      if (allowPending) return tpl;
      throw new AppError(400, "TEMPLATE_PENDING", `The message "${tpl.name}" isn't approved by Meta yet — it can go out as soon as Meta approves it.`);
    }
    if (tpl.status !== "APPROVED") {
      throw new ValidationError(`This campaign's template "${tpl.name}" isn't approved by Meta yet (status: ${tpl.status}). Wait for approval or send without a custom template.`);
    }
    return tpl;
  }

  // الصوت / الصور بيترفعوا لـ Meta مرة واحدة للحملة كلها، ونفس الـ id بيتبعت لكل المستلمين
  private async prepare(conn: MetaConnection, campaign: CampaignForSend, tpl: CampaignTemplate | null, vars: number): Promise<Plan> {
    if (campaign.kind === "VOICE") {
      const up = await this.gateway.uploadAudio(conn, campaign.audioBase64!);
      if (!up.ok || !up.mediaId) throw new ValidationError(up.error || "Failed to upload the voice recording to Meta");
      return { kind: "VOICE", mediaId: up.mediaId };
    }
    let mediaIds: string[] = [];
    if (tpl) {
      const up = await this.gateway.uploadTemplateImages(conn, tpl);
      if (!up.ok) throw new ValidationError(`Couldn't prepare the template images: ${up.error}`);
      mediaIds = up.mediaIds;
    }
    return { kind: "TEXT", tpl, vars, mediaIds };
  }

  private async deliver(conn: MetaConnection, campaign: CampaignForSend, plan: Plan, skipped: number, alreadySent = 0) {
    let sent = alreadySent;
    let failed = 0;
    let unknown = 0;
    let done = 0;
    let stopped = false;
    // تحديثات العدّاد ورا بعض (عشان رقم قديم مايكتبش فوق رقم أحدث)
    let saving: Promise<void> = Promise.resolve();
    const saveProgress = () => {
      saving = saving.then(() => this.store.progress(campaign.id, sent, failed)).catch((e) => console.error(`[whatsapp] campaign ${campaign.id} progress:`, e));
    };

    try {
      await runPool(campaign.recipients, this.limits.concurrency, async (r) => {
        // السيرفر بيتقفل (نشر نسخة جديدة): نقف بين الرسايل والباقي يتكمّل بعدين
        if (stopped || isShuttingDown()) {
          stopped = true;
          return;
        }
        let outcome: Outcome = "failed";
        try {
          outcome = await this.sendOne(conn, campaign.tenantId, campaign.id, r, plan);
        } catch (err) {
          console.error(`[whatsapp] campaign ${campaign.id} → …${r.phone.slice(-4)}:`, (err as Error)?.message);
        }
        if (outcome === "sent") sent++;
        else if (outcome === "unknown") unknown++;
        else failed++;
        if (++done % this.limits.progressEvery === 0) saveProgress();
      });
    } finally {
      await saving;
      const status = stopped || (sent === 0 && failed + unknown > 0) ? "FAILED" : "SENT";
      const notes = [stopped ? INTERRUPTED_NOTE : "", unknown ? unknownNote(unknown) : ""].filter(Boolean).join(" ");
      await this.store.finish(campaign.id, status, sent, failed, skipped, notes || null);
    }
  }

  private async sendOne(conn: MetaConnection, tenantId: string, campaignId: string, r: Recipient, plan: Plan): Promise<Outcome> {
    if (plan.kind === "VOICE") {
      // واتساب مايسمحش بصوت حر إلا للي كلّم الحساب في آخر 24 ساعة - متوقع إن بعضهم يفشل
      const voice = await this.gateway.sendAudio(conn, r.phone, plan.mediaId);
      await this.record({ tenantId, campaignId }, r, "🎤 Voice note", voice);
      return outcomeOf(voice);
    }
    const { tpl, vars, mediaIds } = plan;
    const params = vars === 1 ? [String(r.name || "").trim() || "there"] : [];
    const result: SendResult = tpl
      ? await this.gateway.sendTemplate(conn, r.phone, tpl.name, tpl.language, buildSendComponents(tpl, mediaIds, params))
      : await this.gateway.sendHelloWorld(conn, r.phone);
    // الرسالة بتظهر في Team Inbox كمان (عشان ردود العملاء تبان جنبها)
    await this.record({ tenantId, campaignId }, r, tpl ? renderTemplatePreview(tpl, params) : "hello_world (Meta test template)", result);
    return outcomeOf(result);
  }

  // السجل ده هو اللي بيقول مين وصلته الحملة (لو اتقطعت وكمّلناها)
  private record(c: { tenantId: string; campaignId: string }, r: Recipient, body: string, result: SendResult) {
    return this.store.recordOutgoing({
      tenantId: c.tenantId,
      contactPhone: r.phone,
      contactName: r.name || null,
      body,
      waMessageId: result.ok ? result.messageId ?? null : null,
      ok: result.ok,
      unknown: !result.ok && Boolean(result.unknown),
      error: result.ok ? null : result.error ?? null,
      campaignId: c.campaignId,
    });
  }
}

// تشغيل fn على كل العناصر، بحد أقصى limit في نفس الوقت
export async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}
