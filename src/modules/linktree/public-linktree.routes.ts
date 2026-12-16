import { Router } from "express";
import { prisma } from "../../config/db";
import { isModuleLive } from "../../utils/platform-config";
import { linkVisible, recordClick, recordView, shouldCountView, tenantIdForPage } from "./linktree-extras";
import { clientIp } from "../../utils/visitor-country";
import { SlidingWindowLimiter } from "../../utils/rate-limit";

// راوتر عام بالكامل - أي حد يقدر يفتح صفحة الينكتري من غير حساب،
// بالظبط زي منطق الكتالوج والحجز العامين
export const publicLinktreeRouter = Router();

// كام ضغطة من نفس الجهاز على نفس الرابط بتتحسب كل 10 دقايق
const clickLimiter = new SlidingWindowLimiter(5, 10 * 60_000);

// الاسم القصير (handle) أو اسم الشركة (اللينك القديم يفضل شغال)
async function findTenantBySlug(slug: string) {
  const id = await tenantIdForPage(slug);
  const tenant = id ? await prisma.tenant.findUnique({ where: { id } }) : null;
  // الرابط العام يشتغل بس لو مشترك فعليًا في linktree وماكانش انتهى
  // الاشتراك (مش وقت التجربة المجانية)
  // شغال = اشتراك (شامل أيام السماح) والحساب مش موقوف
  if (!tenant || !(await isModuleLive(tenant, "linktree"))) return null;
  return tenant;
}

publicLinktreeRouter.get("/:slug", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "This page isn't available" });

  const [settings, links] = await Promise.all([
    prisma.linktreeSettings.findUnique({ where: { tenantId: tenant.id } }),
    prisma.linktreeLink.findMany({ where: { tenantId: tenant.id }, orderBy: { sortOrder: "asc" } }),
  ]);
  // المخفي واللي معدّى تاريخه مايظهرش
  const now = new Date();
  const shown = links.filter((l: any) => linkVisible(l, now));

  res.json({
    displayName: settings?.displayName ?? tenant.name,
    bio: settings?.bio ?? "",
    avatarDataUrl: settings?.avatarDataUrl ?? null,
    avatarStyle: settings?.avatarStyle ?? null,
    themeColor: settings?.themeColor ?? "#38BDF8",
    backgroundColor: settings?.backgroundColor ?? "#f0f9ff",
    pageTemplate: settings?.pageTemplate ?? "classic",
    pageStyle: settings?.pageStyle ?? null,
    coverDataUrl: settings?.coverDataUrl ?? null,
    backgroundDataUrl: settings?.backgroundDataUrl ?? null,
    slug: tenant.slug,
    links: shown.map((l: any) => ({ id: l.id, label: l.label, url: l.url, kind: l.kind, fileName: l.fileName, fileSize: l.fileSize, icon: l.icon, iconDataUrl: l.iconDataUrl })),
  });
});

// تسجيل نقرة حقيقية - بتزيد فعليًا في قاعدة البيانات كل ما زائر
// يدوس على رابط، مش رقم وهمي بيتحسب في المتصفح
publicLinktreeRouter.post("/:slug/click/:linkId", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "This page isn't available" });

  const link = await prisma.linktreeLink.findFirst({ where: { id: req.params.linkId, tenantId: tenant.id } });
  if (!link || !linkVisible(link)) return res.status(404).json({ error: "Link not found" });

  // نفس الجهاز يضغط نفس الرابط كتير = بنرد عادي بس الرقم مابيتنفخش (SEC-R-17)
  if (!clickLimiter.hit(`${link.id}:${clientIp(req)}`)) await recordClick(tenant.id, link.id);
  res.json({ ok: true });
});

// زيارة للصفحة (مرة لكل جهاز كل 30 دقيقة) - الأرقام في الداشبورد
publicLinktreeRouter.post("/:slug/view", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "This page isn't available" });
  if (shouldCountView(`${tenant.id}:${clientIp(req)}`)) await recordView(tenant.id);
  res.json({ ok: true });
});

// تحميل ملف مرفوع - attachment + nosniff عشان الملف مايتفتحش كصفحة
// نشطة في المتصفح، وبيتحسب كنقرة حقيقية
publicLinktreeRouter.get("/:slug/files/:linkId", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "This page isn't available" });

  const link = await prisma.linktreeLink.findFirst({
    where: { id: req.params.linkId, tenantId: tenant.id, kind: "FILE" },
    include: { file: true },
  });
  if (!link || !link.file || !linkVisible(link)) return res.status(404).json({ error: "File not found" });

  if (!clickLimiter.hit(`${link.id}:${clientIp(req)}`)) await recordClick(tenant.id, link.id);
  res.setHeader("Content-Type", link.file.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `attachment; filename="${(link.fileName ?? "file").replace(/[^\w.\- ]/g, "_")}"`);
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.send(Buffer.from(link.file.data));
});
