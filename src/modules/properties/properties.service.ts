import { createHash } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { localNow, menuTimezone } from "../catalog/menu-hours";
import { alertNewEnquiry, alertNewViewing, sendViewingConfirmed } from "./property-notify";
import { VIEWING_DAYS_AHEAD, addDays, readViewingHours, viewingCalendar } from "./property-viewings";
import { AppError, NotFoundError } from "../../core/errors";
import { getTenantMoney, isCurrencyCode, rateFor, toUsd } from "../../utils/money";
import { createNotification } from "../notifications/notifications.service";
import { isValidEmail, sendEmail } from "../../utils/email";
import { isModuleLive } from "../../utils/platform-config";
import { PropertiesRepository } from "./properties.repository";
import { PropertyVideoService, playableMime, propertyVideoUrl } from "./property-video";
import {
  MAX_LISTINGS,
  MAX_PHOTOS,
  decodeImageDataUrl,
  isSamePhotoSet,
  normalizeListing,
  resolveListingPrice,
  toSummary,
  type ListingInput,
} from "./properties.schemas";

type Settings = Awaited<ReturnType<PropertiesRepository["settings"]>>;
type Detail = NonNullable<Awaited<ReturnType<PropertiesRepository["findDetail"]>>>;

export interface ImageBytes {
  mime: string;
  bytes: Buffer;
  etag: string;
}

const notFound = () => new NotFoundError("This property wasn't found");

export class PropertiesService {
  constructor(
    private readonly repo = new PropertiesRepository(),
    private readonly videos = new PropertyVideoService()
  ) {}

  // ---------- لوحة التاجر ----------
  async getSettings(tenantId: string) {
    return this.repo.settings(tenantId);
  }

  async updateSettings(tenantId: string, patch: Record<string, unknown>) {
    return this.repo.updateSettings(tenantId, patch);
  }

  // كل عقار معاه: زيارات الصفحة + عدد الاستفسارات + عدد المعاينات
  async listListings(tenantId: string) {
    const [rows, counts] = await Promise.all([this.repo.listSummaries(tenantId), this.repo.countsByListing(tenantId)]);
    return rows.map((r) => ({ ...toSummary(r), enquiries: counts.enquiries.get(r.id) ?? 0, viewings: counts.viewings.get(r.id) ?? 0 }));
  }

  async getListing(tenantId: string, id: string) {
    const row = await this.repo.findDetail(tenantId, id);
    if (!row) throw notFound();
    const video = await this.videos.info(tenantId, id);
    return { ...this.detailView(row), uploadedVideo: video ? { ...video, url: `/api/properties/listings/${id}/video/file` } : null };
  }

  async createListing(tenantId: string, input: ListingInput & { title: string }) {
    if ((await this.repo.count(tenantId)) >= MAX_LISTINGS) {
      throw new AppError(400, "LISTING_LIMIT", `You can have up to ${MAX_LISTINGS} properties. Delete old ones to add more.`);
    }
    const data = { ...normalizeListing(input), ...(await this.priceFields(tenantId, input, null)) };
    const created = await this.repo.create(tenantId, { ...data, title: input.title });
    return this.getListing(tenantId, created.id);
  }

  async updateListing(tenantId: string, id: string, input: ListingInput) {
    const current = await this.repo.findRaw(tenantId, id);
    if (!current) throw notFound();
    const data = { ...normalizeListing(input, current.purpose), ...(await this.priceFields(tenantId, input, current)) };
    await this.repo.update(tenantId, id, data);
    return this.getListing(tenantId, id);
  }

  async deleteListing(tenantId: string, id: string) {
    if (!(await this.repo.remove(tenantId, id))) throw notFound();
    await this.videos.removeForListing(tenantId, id);
  }

  async duplicateListing(tenantId: string, id: string) {
    if ((await this.repo.count(tenantId)) >= MAX_LISTINGS) {
      throw new AppError(400, "LISTING_LIMIT", `You can have up to ${MAX_LISTINGS} properties. Delete old ones to add more.`);
    }
    const src = await this.repo.findRaw(tenantId, id);
    if (!src) throw notFound();
    const copy = await this.repo.duplicate(tenantId, id, `${src.title} (copy)`.slice(0, 140));
    if (!copy) throw notFound();
    return this.getListing(tenantId, copy.id);
  }

  async addPhoto(tenantId: string, listingId: string, dataUrl: string) {
    const res = await this.repo.addPhoto(tenantId, listingId, dataUrl, MAX_PHOTOS);
    if (res === null) throw notFound();
    if (res === "LIMIT") throw new AppError(400, "PHOTO_LIMIT", `Up to ${MAX_PHOTOS} photos per property.`);
    return { id: res.id, photoIds: await this.repo.photoIds(tenantId, listingId) };
  }

  async deletePhoto(tenantId: string, listingId: string, photoId: string) {
    if (!(await this.repo.deletePhoto(tenantId, listingId, photoId))) throw new NotFoundError("Photo not found");
    return { photoIds: await this.repo.photoIds(tenantId, listingId) };
  }

  async reorderPhotos(tenantId: string, listingId: string, ids: string[]) {
    if (!(await this.repo.findRaw(tenantId, listingId))) throw notFound();
    const current = await this.repo.photoIds(tenantId, listingId);
    if (!isSamePhotoSet(current, ids)) throw new AppError(400, "PHOTO_ORDER", "The photo list changed — please reload and try again.");
    await this.repo.reorderPhotos(tenantId, listingId, ids);
    return { photoIds: ids };
  }

  async photoBytes(tenantId: string, photoId: string, publicOnly: boolean): Promise<ImageBytes | null> {
    const p = await this.repo.photo(tenantId, photoId, { publicOnly });
    const img = decodeImageDataUrl(p?.dataUrl);
    if (!p || !img) return null;
    // الصورة نفسها مابتتغيرش (التعديل = صورة جديدة) -> الـ id يكفي
    return { ...img, etag: `"ph-${p.id}"` };
  }

  async listInquiries(tenantId: string) {
    const rows = await this.repo.listInquiries(tenantId);
    const ids = [...new Set(rows.map((r) => r.listingId).filter((x): x is string => !!x))];
    const titles = new Map((await this.repo.titlesFor(tenantId, ids)).map((t) => [t.id, t.title]));
    return rows.map((r) => ({ ...r, listingTitle: r.listingId ? titles.get(r.listingId) ?? null : null }));
  }

  async updateInquiry(tenantId: string, id: string, data: { status?: string; notes?: string | null }) {
    if (!(await this.repo.updateInquiry(tenantId, id, data))) throw new NotFoundError("Enquiry not found");
    return this.repo.inquiry(tenantId, id);
  }

  // ---------- المعاينات ----------
  private async viewingConfig(tenantId: string) {
    const s = await this.repo.settings(tenantId);
    const booking = await prisma.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } });
    return { s, hours: readViewingHours(s.viewingHours), slotMin: s.viewingSlotMin, tz: menuTimezone(s.timezone, booking?.timezone) };
  }

  private async calendarFor(tenantId: string, listingId: string, now = new Date()) {
    const cfg = await this.viewingConfig(tenantId);
    const local = localNow(cfg.tz, now);
    const from = new Date(`${local.date}T00:00:00Z`);
    const to = new Date(`${addDays(local.date, VIEWING_DAYS_AHEAD)}T00:00:00Z`);
    const taken = await this.repo.takenSlots(listingId, from, to);
    const takenByDay = new Map<string, Set<string>>();
    for (const t of taken) {
      const k = t.date.toISOString().slice(0, 10);
      if (!takenByDay.has(k)) takenByDay.set(k, new Set());
      takenByDay.get(k)!.add(t.time);
    }
    return { cfg, days: viewingCalendar({ hours: cfg.hours, slotMin: cfg.slotMin, tz: cfg.tz, now, takenByDay }) };
  }

  async publicViewingSlots(slug: string, listingId: string) {
    const tenant = await this.liveTenant(slug);
    const listing = await this.repo.findDetail(tenant.id, listingId, { publicOnly: true });
    if (!listing) throw notFound();
    const { cfg, days } = await this.calendarFor(tenant.id, listingId);
    const open = cfg.s.viewingsEnabled && (listing.status === "AVAILABLE" || listing.status === "RESERVED");
    return { enabled: open, slotMin: cfg.slotMin, days: open ? days : [] };
  }

  // العميل بيحجز معاينة: الوقت لازم يكون فاضي فعلًا (السيرفر بيحسب)، واتنين في نفس اللحظة = واحد بس
  async requestViewing(slug: string, listingId: string, input: { name: string; phone: string; email?: string | null; date: string; time: string; message?: string | null }) {
    const tenant = await this.liveTenant(slug);
    const listing = await this.repo.findDetail(tenant.id, listingId, { publicOnly: true });
    if (!listing) throw notFound();
    const { cfg, days } = await this.calendarFor(tenant.id, listingId);
    if (!cfg.s.viewingsEnabled || !(listing.status === "AVAILABLE" || listing.status === "RESERVED")) throw new AppError(409, "VIEWINGS_OFF", "Viewings aren't available for this property.");
    const day = days.find((d) => d.date === input.date);
    if (!day || !day.times.includes(input.time)) throw new AppError(409, "SLOT_TAKEN", "This time isn't available any more — please pick another one.");
    const inquiry = await this.repo.createInquiry({ tenantId: tenant.id, listingId, name: input.name, phone: input.phone, email: input.email ?? null, message: input.message ?? null });
    await this.repo.updateInquiry(tenant.id, inquiry.id, { status: "VIEWING" });
    let viewing;
    try {
      viewing = await this.repo.createViewing({ tenantId: tenant.id, listingId, inquiryId: inquiry.id, name: input.name, phone: input.phone, email: input.email ?? null, date: new Date(`${input.date}T00:00:00Z`), time: input.time, note: input.message ?? null });
    } catch (e) {
      await this.repo.deleteInquiry(tenant.id, inquiry.id);
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError(409, "SLOT_TAKEN", "Someone just booked this time — please pick another one.");
      throw e;
    }
    await createNotification({
      tenantId: tenant.id,
      type: "CATALOG_ORDER",
      title: "New viewing request",
      body: `${input.name} wants to see "${listing.title}" on ${input.date} at ${input.time}.`,
      link: "/properties?tab=viewings",
    }).catch(() => {});
    void alertNewViewing(tenant.id, { name: input.name, phone: input.phone, date: input.date, time: input.time, listingTitle: listing.title }).catch(() => {});
    return { id: viewing.id, date: input.date, time: input.time };
  }

  async listViewings(tenantId: string, from?: string, to?: string) {
    const cfg = await this.viewingConfig(tenantId);
    const today = localNow(cfg.tz, new Date()).date;
    const f = from ?? addDays(today, -7);
    const t = to ?? addDays(today, 30);
    const rows = await this.repo.listViewings(tenantId, new Date(`${f}T00:00:00Z`), new Date(`${t}T00:00:00Z`));
    const titles = new Map((await this.repo.titlesFor(tenantId, [...new Set(rows.map((r) => r.listingId))])).map((x) => [x.id, x.title]));
    return { today, viewings: rows.map((r) => ({ ...r, date: r.date.toISOString().slice(0, 10), listingTitle: titles.get(r.listingId) ?? null })) };
  }

  // الوكيل بيضيف معاينة بنفسه (من استفسار أو مكالمة) - متأكدة على طول + واتساب للعميل
  async agentViewing(tenantId: string, input: { listingId: string; inquiryId?: string | null; name: string; phone: string; date: string; time: string; note?: string | null }) {
    const listing = await this.repo.findRaw(tenantId, input.listingId);
    if (!listing) throw notFound();
    if (input.inquiryId && !(await this.repo.inquiry(tenantId, input.inquiryId))) throw new NotFoundError("Enquiry not found");
    let v;
    try {
      v = await this.repo.createViewing({ tenantId, listingId: input.listingId, inquiryId: input.inquiryId ?? null, name: input.name, phone: input.phone, date: new Date(`${input.date}T00:00:00Z`), time: input.time, note: input.note ?? null, status: "CONFIRMED" });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError(409, "SLOT_TAKEN", "There is already a viewing for this property at that time.");
      throw e;
    }
    if (input.inquiryId) await this.repo.updateInquiry(tenantId, input.inquiryId, { status: "VIEWING" });
    const whatsapp = await sendViewingConfirmed(tenantId, v.id);
    return { id: v.id, whatsapp };
  }

  // تأكيد / تم / مجاش / إلغاء / تغيير الميعاد. التأكيد (أو تغيير ميعاد متأكد) = واتساب للعميل
  async updateViewing(tenantId: string, id: string, input: { status?: string; date?: string; time?: string; note?: string | null }) {
    const v = await this.repo.viewing(tenantId, id);
    if (!v) throw new NotFoundError("Viewing not found");
    const moved = (!!input.date && input.date !== v.date.toISOString().slice(0, 10)) || (!!input.time && input.time !== v.time);
    const data: Prisma.PropertyViewingUpdateManyMutationInput = {};
    if (input.status) data.status = input.status;
    if (input.date) data.date = new Date(`${input.date}T00:00:00Z`);
    if (input.time) data.time = input.time;
    if (input.note !== undefined) data.note = input.note;
    if (moved) data.waConfirmedAt = null;
    try {
      await this.repo.updateViewing(tenantId, id, data);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError(409, "SLOT_TAKEN", "There is already a viewing for this property at that time.");
      throw e;
    }
    const after = (await this.repo.viewing(tenantId, id))!;
    let whatsapp: string | null = null;
    if (after.status === "CONFIRMED" && (v.status !== "CONFIRMED" || moved)) whatsapp = await sendViewingConfirmed(tenantId, id);
    if (after.inquiryId && (after.status === "DONE" || after.status === "CONFIRMED")) {
      const inq = await this.repo.inquiry(tenantId, after.inquiryId);
      if (inq && (inq.status === "NEW" || inq.status === "CONTACTED")) await this.repo.updateInquiry(tenantId, inq.id, { status: "VIEWING" });
    }
    return { viewing: { ...after, date: after.date.toISOString().slice(0, 10) }, whatsapp };
  }

  async resendViewingConfirmation(tenantId: string, id: string) {
    const v = await this.repo.viewing(tenantId, id);
    if (!v) throw new NotFoundError("Viewing not found");
    if (v.status !== "CONFIRMED") throw new AppError(409, "NOT_CONFIRMED", "Confirm the viewing first.");
    return { whatsapp: await sendViewingConfirmed(tenantId, id) };
  }

  // ---------- الصفحة العامة ----------
  async liveTenant(slug: string) {
    const tenant = await this.repo.tenantBySlug(slug);
    if (!tenant || !(await isModuleLive(tenant, "properties"))) throw new NotFoundError("This page isn't available");
    return tenant;
  }

  async publicPage(slug: string) {
    const tenant = await this.liveTenant(slug);
    const [settings, rows, companyMoney] = await Promise.all([this.repo.settings(tenant.id), this.repo.listSummaries(tenant.id, { publicOnly: true }), getTenantMoney(tenant.id)]);
    const money = propertyMoney(settings, companyMoney);
    return {
      page: this.publicSettings(slug, tenant.name, settings),
      currency: money.currency,
      rate: rateFor(money.currency, money.rates),
      listings: rows.map((r) => toSummary(r, { hidePrice: !settings.showPrices })),
    };
  }

  async publicListing(slug: string, id: string, opts: { countView?: boolean } = {}) {
    const tenant = await this.liveTenant(slug);
    const row = await this.repo.findDetail(tenant.id, id, { publicOnly: true });
    if (!row) throw notFound();
    const [settings, companyMoney] = await Promise.all([this.repo.settings(tenant.id), getTenantMoney(tenant.id)]);
    const money = propertyMoney(settings, companyMoney);
    if (opts.countView !== false) await this.repo.incrementViews(tenant.id, id);
    const video = await this.videos.info(tenant.id, id);
    return {
      page: this.publicSettings(slug, tenant.name, settings),
      currency: money.currency,
      rate: rateFor(money.currency, money.rates),
      listing: {
        ...this.detailView(row, { hidePrice: !settings.showPrices }),
        uploadedVideo: video ? { id: video.id, mime: playableMime(video.mime), url: propertyVideoUrl(slug, video.id) } : null,
      },
    };
  }

  async publicPhoto(slug: string, photoId: string) {
    const tenant = await this.liveTenant(slug);
    return this.photoBytes(tenant.id, photoId, true);
  }

  async publicBrandImage(slug: string, kind: "logo" | "cover"): Promise<ImageBytes | null> {
    const tenant = await this.liveTenant(slug);
    const s = await this.repo.settings(tenant.id);
    const dataUrl = kind === "logo" ? s.logoDataUrl : s.coverDataUrl;
    const img = decodeImageDataUrl(dataUrl);
    if (!img || !dataUrl) return null;
    return { ...img, etag: `"${kind}-${createHash("sha1").update(dataUrl).digest("hex").slice(0, 20)}"` };
  }

  async createInquiry(slug: string, input: { listingId?: string | null; name: string; phone: string; email?: string | null; message?: string | null }) {
    const tenant = await this.liveTenant(slug);
    let listingTitle: string | null = null;
    if (input.listingId) {
      const listing = await this.repo.findDetail(tenant.id, input.listingId, { publicOnly: true });
      if (!listing) throw notFound();
      listingTitle = listing.title;
    }
    const inquiry = await this.repo.createInquiry({
      tenantId: tenant.id,
      listingId: input.listingId ?? null,
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
      message: input.message ?? null,
    });

    const about = listingTitle ? ` about "${listingTitle}"` : "";
    // نوع الإشعار enum ثابت في الداتابيز - CATALOG_ORDER أقرب نوع (طلب جديد من صفحة عامة)
    await createNotification({
      tenantId: tenant.id,
      type: "CATALOG_ORDER",
      title: "New property enquiry",
      body: `${input.name} (${input.phone}) asked${about}.`,
      link: "/properties?tab=enquiries",
    });
    const settings = await this.repo.settings(tenant.id);
    if (isValidEmail(settings.email)) {
      const lines = [
        `New enquiry${about}`,
        "",
        `Name: ${input.name}`,
        `Phone: ${input.phone}`,
        input.email ? `Email: ${input.email}` : null,
        input.message ? `Message: ${input.message}` : null,
        "",
        "Open your dashboard → Properties → Enquiries to reply.",
      ].filter((l) => l !== null);
      sendEmail(settings.email, `New property enquiry from ${input.name}`, lines.join("\n")).catch(() => {});
    }
    // واتساب الوكيل (لو كتب رقمه في الإعدادات)
    void alertNewEnquiry(tenant.id, { name: input.name, phone: input.phone, message: input.message, listingTitle }).catch(() => {});
    return { id: inquiry.id };
  }

  // ---------- مساعدين ----------
  private async priceFields(tenantId: string, input: ListingInput, current: Parameters<typeof resolveListingPrice>[1]) {
    if (input.price === undefined && input.priceCurrency === undefined) return {};
    const { rates } = await getTenantMoney(tenantId);
    return resolveListingPrice(input, current, (amount, currency) => toUsd(amount, currency, rates));
  }

  private detailView(row: Detail, opts: { hidePrice?: boolean } = {}) {
    return {
      ...toSummary(row, opts),
      mapUrl: row.mapUrl,
      videoUrl: row.videoUrl,
      tourUrl: row.tourUrl,
      description: row.description,
      features: row.features,
      photoIds: row.photos.map((p) => p.id),
    };
  }

  private publicSettings(slug: string, tenantName: string, s: Settings) {
    const v = s.updatedAt.getTime();
    const base = `/api/public/properties/${encodeURIComponent(slug)}`;
    return {
      slug,
      brandName: s.brandName || tenantName,
      about: s.about,
      logoUrl: s.logoDataUrl ? `${base}/logo?v=${v}` : null,
      coverUrl: s.coverDataUrl ? `${base}/cover?v=${v}` : null,
      accentColor: s.accentColor,
      whatsapp: s.whatsapp,
      phone: s.phone,
      email: s.email,
      showPrices: s.showPrices,
    };
  }
}


// عملة العقارات: اختيار التاجر جوه الخدمة، وإلا عملة الشركة
export function propertyMoney<R>(settings: { currency?: string | null }, company: { currency: string; rates: R }): { currency: string; rates: R } {
  return isCurrencyCode(settings.currency) ? { currency: settings.currency, rates: company.rates } : company;
}
