import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { AppError, NotFoundError } from "../../core/errors";
import { isModuleLive } from "../../utils/platform-config";
import { HERO_VIDEO_MAX_BYTES, HERO_VIDEO_TYPES, heroVideoIdFromUrl, heroVideoUrl, readContent } from "./website.schemas";

// فيديو غلاف الموقع التعريفي (2026-12-06): فيديو واحد لكل شركة (BYTEA)، الاستبدال بيمسح القديم.
// الرابط العام /api/public/website/video/<id> بيشتغل بس لو الموقع منشور والخدمة شغالة.

export type HeroVideoType = (typeof HERO_VIDEO_TYPES)[number];

// نتأكد إن الملف فعلًا فيديو من أول بايتات (مش بنصدّق الاسم/النوع اللي جاي من المتصفح)
export function sniffVideo(buf: Buffer): HeroVideoType | null {
  if (buf.length >= 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") return "video/mp4";
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video/webm";
  return null;
}

// كل كلام Prisma هنا - وكل استعلام مربوط بـ tenantId
export class HeroVideoRepository {
  meta(tenantId: string) {
    return prisma.websiteHeroVideo.findUnique({ where: { tenantId }, select: { id: true, mime: true, size: true, createdAt: true } });
  }

  metaById(id: string) {
    return prisma.websiteHeroVideo.findUnique({ where: { id }, select: { id: true, tenantId: true, mime: true, size: true } });
  }

  // فيديو واحد بس: نمسح القديم ونحط الجديد في نفس الـ transaction
  replace(tenantId: string, mime: string, data: Buffer) {
    return prisma.$transaction(async (tx) => {
      await tx.websiteHeroVideo.deleteMany({ where: { tenantId } });
      return tx.websiteHeroVideo.create({ data: { tenantId, mime, size: data.length, data }, select: { id: true, mime: true, size: true, createdAt: true } });
    });
  }

  async remove(tenantId: string) {
    const r = await prisma.websiteHeroVideo.deleteMany({ where: { tenantId } });
    return r.count > 0;
  }

  async bytes(tenantId: string, id: string) {
    const row = await prisma.websiteHeroVideo.findFirst({ where: { id, tenantId }, select: { data: true } });
    return row ? Buffer.from(row.data) : null;
  }

  // جزء من الفيديو (تقديم/ترجيع) من غير مانقرا الملف كله
  async slice(tenantId: string, id: string, start: number, length: number) {
    const rows = await prisma.$queryRaw<{ chunk: Buffer | null }[]>(
      Prisma.sql`SELECT substring("data" from ${start + 1}::int for ${length}::int) AS chunk FROM "website_hero_videos" WHERE "id" = ${id} AND "tenantId" = ${tenantId}`
    );
    const c = rows[0]?.chunk;
    return c ? Buffer.from(c) : null;
  }

  tenant(id: string) {
    return prisma.tenant.findUnique({ where: { id } });
  }

  settings(tenantId: string) {
    return prisma.websiteSettings.findUnique({ where: { tenantId }, select: { published: true, content: true } });
  }

  saveContent(tenantId: string, content: object) {
    return prisma.websiteSettings.updateMany({ where: { tenantId }, data: { content } });
  }
}

export class HeroVideoService {
  constructor(private readonly repo = new HeroVideoRepository()) {}

  async info(tenantId: string) {
    const m = await this.repo.meta(tenantId);
    return m ? { id: m.id, mime: m.mime, size: m.size, url: heroVideoUrl(m.id), createdAt: m.createdAt } : null;
  }

  // رفع/استبدال. المحتوى بيتحدّث بالرابط الجديد على طول (الصورة بتاعة أول لقطة بتيجي بعدها من الواجهة)
  async upload(tenantId: string, declared: string | undefined, data: Buffer | undefined) {
    if (!data || !Buffer.isBuffer(data) || data.length === 0) throw new AppError(400, "NO_FILE", "Please choose a video file.");
    if (data.length > HERO_VIDEO_MAX_BYTES) throw new AppError(413, "VIDEO_TOO_BIG", "The video is bigger than 20 MB. Please use a short clip (10–20 seconds).");
    const real = sniffVideo(data);
    const declaredOk = !declared || declared === "application/octet-stream" || (HERO_VIDEO_TYPES as readonly string[]).includes(declared);
    if (!real || !declaredOk) {
      throw new AppError(400, "VIDEO_TYPE", "Please upload an MP4 or WebM video.");
    }
    const saved = await this.repo.replace(tenantId, real, data);
    await this.patchHero(tenantId, { videoUrl: heroVideoUrl(saved.id) });
    return { id: saved.id, mime: saved.mime, size: saved.size, url: heroVideoUrl(saved.id), createdAt: saved.createdAt };
  }

  async remove(tenantId: string) {
    const removed = await this.repo.remove(tenantId);
    await this.patchHero(tenantId, { videoUrl: null, posterPhotoId: null });
    if (!removed) throw new NotFoundError("Video not found");
  }

  // رابط فيديو مش بتاع الشركة (أو اتمسح) بيتشال من المحتوى قبل الحفظ
  async keepOwnVideo<C extends { hero: { videoUrl: string | null } }>(tenantId: string, content: C): Promise<C> {
    const wanted = heroVideoIdFromUrl(content.hero.videoUrl);
    if (!wanted) return content.hero.videoUrl ? { ...content, hero: { ...content.hero, videoUrl: null } } : content;
    const m = await this.repo.meta(tenantId);
    return m?.id === wanted ? content : { ...content, hero: { ...content.hero, videoUrl: null } };
  }

  // الصفحة العامة: الموقع منشور + الخدمة شغالة
  async publicVideo(id: string) {
    const m = await this.repo.metaById(id);
    if (!m) return null;
    const [tenant, settings] = await Promise.all([this.repo.tenant(m.tenantId), this.repo.settings(m.tenantId)]);
    if (!tenant || !settings?.published || !(await isModuleLive(tenant, "website"))) return null;
    return m;
  }

  slice(tenantId: string, id: string, start: number, length: number) {
    return this.repo.slice(tenantId, id, start, length);
  }

  bytes(tenantId: string, id: string) {
    return this.repo.bytes(tenantId, id);
  }

  private async patchHero(tenantId: string, patch: { videoUrl?: string | null; posterPhotoId?: string | null }) {
    const s = await this.repo.settings(tenantId);
    if (!s) return;
    const c = readContent(s.content);
    await this.repo.saveContent(tenantId, { ...c, hero: { ...c.hero, ...patch } });
  }
}
