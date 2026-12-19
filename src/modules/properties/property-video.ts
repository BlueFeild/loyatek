import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { AppError, NotFoundError } from "../../core/errors";
import { isModuleLive } from "../../utils/platform-config";

// فيديو مرفوع لكل عقار (2026-12-19): فيديو واحد لكل عقار (BYTEA) - نفس طريقة فيديو غلاف الموقع.
// الرابط العام /api/public/properties/<slug>/videos/<id> بيشتغل بس لو العقار ظاهر والخدمة شغالة.

export const PROPERTY_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const PROPERTY_VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"] as const;
export type PropertyVideoType = (typeof PROPERTY_VIDEO_TYPES)[number];
export const VIDEO_TOO_BIG_MESSAGE = "The video is bigger than 50 MB. Please use a shorter clip.";

// نعرف نوع الملف من أول بايتات (مش من الاسم)
export function sniffPropertyVideo(buf: Buffer): PropertyVideoType | null {
  if (buf.length >= 12) {
    const box = buf.subarray(4, 8).toString("latin1");
    if (box === "ftyp") return buf.subarray(8, 12).toString("latin1") === "qt  " ? "video/quicktime" : "video/mp4";
    if (box === "moov" || box === "wide" || box === "mdat" || box === "free" || box === "skip") return "video/quicktime";
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video/webm";
  return null;
}

// MOV (فيديو الآيفون) غالبًا H.264 - المتصفحات بتشغّله لما يتبعت كـ mp4
export const playableMime = (mime: string) => (mime === "video/quicktime" ? "video/mp4" : mime);

export const propertyVideoUrl = (slug: string, id: string) => `/api/public/properties/${encodeURIComponent(slug)}/videos/${id}`;

const META = { id: true, tenantId: true, listingId: true, mime: true, size: true, createdAt: true } as const;

// كل كلام Prisma هنا - وكل استعلام مربوط بـ tenantId
export class PropertyVideoRepository {
  meta(tenantId: string, listingId: string) {
    return prisma.propertyVideo.findFirst({ where: { tenantId, listingId }, select: META });
  }
  metaById(tenantId: string, id: string) {
    return prisma.propertyVideo.findFirst({ where: { id, tenantId }, select: META });
  }
  listing(tenantId: string, listingId: string, publicOnly = false) {
    return prisma.propertyListing.findFirst({
      where: { id: listingId, tenantId, ...(publicOnly ? { status: { not: "HIDDEN" } } : {}) },
      select: { id: true },
    });
  }
  // فيديو واحد لكل عقار: نمسح القديم ونحط الجديد في نفس الـ transaction
  replace(tenantId: string, listingId: string, mime: string, data: Buffer) {
    return prisma.$transaction(async (tx) => {
      await tx.propertyVideo.deleteMany({ where: { tenantId, listingId } });
      return tx.propertyVideo.create({ data: { tenantId, listingId, mime, size: data.length, data }, select: META });
    });
  }
  async remove(tenantId: string, listingId: string) {
    const r = await prisma.propertyVideo.deleteMany({ where: { tenantId, listingId } });
    return r.count > 0;
  }
  async bytes(tenantId: string, id: string) {
    const row = await prisma.propertyVideo.findFirst({ where: { id, tenantId }, select: { data: true } });
    return row ? Buffer.from(row.data) : null;
  }
  async slice(tenantId: string, id: string, start: number, length: number) {
    const rows = await prisma.$queryRaw<{ chunk: Buffer | null }[]>(
      Prisma.sql`SELECT substring("data" from ${start + 1}::int for ${length}::int) AS chunk FROM "property_videos" WHERE "id" = ${id} AND "tenantId" = ${tenantId}`
    );
    const c = rows[0]?.chunk;
    return c ? Buffer.from(c) : null;
  }
  tenantBySlug(slug: string) {
    return prisma.tenant.findUnique({ where: { slug } });
  }
}

export type PropertyVideoMeta = { id: string; mime: string; size: number; createdAt: Date };

export class PropertyVideoService {
  constructor(private readonly repo = new PropertyVideoRepository()) {}

  info(tenantId: string, listingId: string) {
    return this.repo.meta(tenantId, listingId).then((m) => (m ? view(m) : null));
  }

  async upload(tenantId: string, listingId: string, declared: string | undefined, data: Buffer | undefined) {
    if (!(await this.repo.listing(tenantId, listingId))) throw new NotFoundError("Property not found");
    if (!data || !Buffer.isBuffer(data) || data.length === 0) throw new AppError(400, "NO_FILE", "Please choose a video file.");
    if (data.length > PROPERTY_VIDEO_MAX_BYTES) throw new AppError(413, "VIDEO_TOO_BIG", VIDEO_TOO_BIG_MESSAGE);
    const real = sniffPropertyVideo(data);
    const declaredOk = !declared || declared === "application/octet-stream" || (PROPERTY_VIDEO_TYPES as readonly string[]).includes(declared);
    if (!real || !declaredOk) throw new AppError(400, "VIDEO_TYPE", "Please upload an MP4, WebM or MOV video.");
    return view(await this.repo.replace(tenantId, listingId, real, data));
  }

  async remove(tenantId: string, listingId: string) {
    if (!(await this.repo.remove(tenantId, listingId))) throw new NotFoundError("Video not found");
  }

  removeForListing(tenantId: string, listingId: string) {
    return this.repo.remove(tenantId, listingId);
  }

  // الصفحة العامة: الخدمة شغالة + العقار مش مخفي + الفيديو تبع نفس الشركة
  async publicVideo(slug: string, id: string) {
    const tenant = await this.repo.tenantBySlug(slug);
    if (!tenant || !(await isModuleLive(tenant, "properties"))) return null;
    const m = await this.repo.metaById(tenant.id, id);
    if (!m || !(await this.repo.listing(tenant.id, m.listingId, true))) return null;
    return m;
  }

  // للتاجر (معاينة حتى لو العقار مخفي)
  ownVideo(tenantId: string, listingId: string) {
    return this.repo.meta(tenantId, listingId);
  }

  slice(tenantId: string, id: string, start: number, length: number) {
    return this.repo.slice(tenantId, id, start, length);
  }
  bytes(tenantId: string, id: string) {
    return this.repo.bytes(tenantId, id);
  }
}

const view = (m: PropertyVideoMeta) => ({ id: m.id, mime: m.mime, size: m.size, createdAt: m.createdAt });
