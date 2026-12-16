import { randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { newTrialExpiry } from "../../utils/platform-config";
import { container } from "../../core/container";
import { isUniqueViolation } from "../../utils/prisma-errors";
import { generateUniqueSlug } from "../../utils/slug";
import { trackPlatformEvent } from "../analytics/analytics.service";

// إنشاء شركة إضافية حقيقية لنفس صاحب حساب موجود بالفعل - مشترك بين
// تفعيل طلب "EXTRA_COMPANY" من السوبر أدمن (المسار الوحيد المتاح
// دلوقتي، بعد ما بقى لازم دفع فعلي عن طريق الـ checkout). نفس
// الميكانيزم القديم (User حقيقي مستقل isLinkedCompany:true + ربط
// CompanyMembership) - من غير أي تغيير في قاعدة "كل User تابع لشركة
// واحدة بس"
export async function createLinkedCompany(ownerUserId: string, name: string, industry: string, opts: { free?: boolean } = {}) {
  const tenant = await withCompanyDetails(name, opts, (details) => prisma.$transaction((tx) => createLinkedCompanyInTx(tx, ownerUserId, name, industry, details, opts), { timeout: 20_000 }));
  await afterCompanyCreated(tenant.id, opts);
  return tenant;
}

export interface NewCompanyDetails {
  slug: string;
  trialExpiresAt: Date | null;
}
// الرابط وتاريخ التجربة بيتحسبوا قبل الـ transaction (تدقيق N5): لو جواها كل واحدة كانت بتمسك اتصالين بقاعدة
// البيانات، وشوية طلبات مع بعض كانوا بيوقفوا السيرفر. شركة تانية خدت نفس الرابط في النص = نجرّب برابط جديد
export async function withCompanyDetails<T>(name: string, opts: { free?: boolean }, run: (details: NewCompanyDetails) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const base = await generateUniqueSlug(name);
    const slug = attempt === 1 ? base : `${base}-${randomBytes(3).toString("hex")}`;
    // الشركة المجانية (السوبر أدمن) مالهاش تجربة - كل حاجة مفتوحة دايمًا
    const trialExpiresAt = opts.free ? null : await newTrialExpiry();
    try {
      return await run({ slug, trialExpiresAt });
    } catch (err) {
      if (attempt >= 3 || !isUniqueViolation(err)) throw err;
    }
  }
}

// بعد ما الـ transaction تتأكد بس: تسجيل الحدث + نقاط التجربة (الاتنين مابيوقفوش إنشاء الشركة)
export async function afterCompanyCreated(tenantId: string, opts: { free?: boolean } = {}) {
  await trackPlatformEvent({ type: "SIGNUP", tenantId });
  // الشركة المجانية (المنصة) رصيدها مفتوح أصلًا - غيرها ياخد نقاط التجربة
  if (!opts.free) await container.trialCreditsService.giveNewCompany(tenantId);
}

// إنشاء الشركة جوه transaction اللي بينادي (تفعيل طلب مدفوع: يا الطلب والشركة والخدمات مع بعض يا ولا حاجة -
// تدقيق PAY-R-02). بعد التأكيد لازم ينادي afterCompanyCreated
export async function createLinkedCompanyInTx(tx: Prisma.TransactionClient, ownerUserId: string, name: string, industry: string, { slug, trialExpiresAt }: NewCompanyDetails, opts: { free?: boolean } = {}) {
  const ownerUser = await tx.user.findUnique({ where: { id: ownerUserId } });
  if (!ownerUser) throw new Error("Owner user not found");

  const tenant = await tx.tenant.create({
    data: {
      name,
      industry: industry as any,
      slug,
      trialExpiresAt,
      ...(opts.free ? { isPlatformOwner: true } : {}),
      users: {
        create: {
          name: ownerUser.name,
          email: ownerUser.email,
          passwordHash: null, // بيدخلها بس عن طريق السويتش، مش بتسجيل دخول منفصل
          role: "OWNER",
          isLinkedCompany: true,
        },
      },
    },
    include: { users: true },
  });

  const branch = await tx.branch.create({ data: { tenantId: tenant.id, name: "Main Branch" } });
  const memberUser = await tx.user.update({ where: { id: tenant.users[0].id }, data: { branchId: branch.id } });

  await tx.companyMembership.create({
    data: { ownerUserId: ownerUser.id, tenantId: tenant.id, memberUserId: memberUser.id },
  });

  return tenant;
}
