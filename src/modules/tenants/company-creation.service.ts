import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { newTrialExpiry } from "../../utils/platform-config";
import { container } from "../../core/container";
import { generateUniqueSlug } from "../../utils/slug";
import { trackPlatformEvent } from "../analytics/analytics.service";

// إنشاء شركة إضافية حقيقية لنفس صاحب حساب موجود بالفعل - مشترك بين
// تفعيل طلب "EXTRA_COMPANY" من السوبر أدمن (المسار الوحيد المتاح
// دلوقتي، بعد ما بقى لازم دفع فعلي عن طريق الـ checkout). نفس
// الميكانيزم القديم (User حقيقي مستقل isLinkedCompany:true + ربط
// CompanyMembership) - من غير أي تغيير في قاعدة "كل User تابع لشركة
// واحدة بس"
export async function createLinkedCompany(ownerUserId: string, name: string, industry: string, opts: { free?: boolean } = {}) {
  const tenant = await prisma.$transaction((tx) => createLinkedCompanyInTx(tx, ownerUserId, name, industry, opts), { timeout: 20_000 });
  await afterCompanyCreated(tenant.id, opts);
  return tenant;
}

// بعد ما الـ transaction تتأكد بس: تسجيل الحدث + نقاط التجربة (الاتنين مابيوقفوش إنشاء الشركة)
export async function afterCompanyCreated(tenantId: string, opts: { free?: boolean } = {}) {
  await trackPlatformEvent({ type: "SIGNUP", tenantId });
  // الشركة المجانية (المنصة) رصيدها مفتوح أصلًا - غيرها ياخد نقاط التجربة
  if (!opts.free) await container.trialCreditsService.giveNewCompany(tenantId);
}

// إنشاء الشركة جوه transaction اللي بينادي (تفعيل طلب مدفوع: يا الطلب والشركة والخدمات مع بعض يا ولا حاجة -
// تدقيق PAY-R-02). بعد التأكيد لازم ينادي afterCompanyCreated
export async function createLinkedCompanyInTx(tx: Prisma.TransactionClient, ownerUserId: string, name: string, industry: string, opts: { free?: boolean } = {}) {
  const ownerUser = await tx.user.findUnique({ where: { id: ownerUserId } });
  if (!ownerUser) throw new Error("Owner user not found");

  const slug = await generateUniqueSlug(name);
  // الشركة المجانية (السوبر أدمن) مالهاش تجربة - كل حاجة مفتوحة دايمًا
  const trialExpiresAt = opts.free ? null : await newTrialExpiry();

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
