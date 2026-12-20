import type { Request } from "express";
import { prisma } from "../../config/db";
import { getOrCreateWalletSettings } from "./wallet.service";
import { publicApiBaseUrl } from "../../utils/public-url";
import {
  GoogleRequester,
  GoogleWalletConfig,
  PassExtras,
  PassMessage,
  buildLoyaltyClass,
  buildLoyaltyObject,
  buildLoyaltyObjectState,
  buildSaveToWalletUrl,
  createGoogleRequester,
  ensureLoyaltyClass,
  loadGoogleWalletConfig,
  objectIdFor,
  patchLoyaltyObjectState,
  upsertLoyaltyObject,
} from "./google-wallet.service";

import { balanceLabel, studioOf, unitLabel } from "./wallet-studio";
import { memberLevel } from "./wallet-members";
import { HeroInput, heroVersion } from "./hero-image";
import { walletCardToken } from "./wallet-card";

// مدخلات صورة الـ hero (نفس الحساب في الرابط وفي الصورة نفسها)
export function heroInputFor(settings: any, customer: any, availableRewards: number): HeroInput {
  const studio = studioOf(settings);
  let progress: number | null = null;
  if (settings.engine !== "stamp" && studio.tiersOn) {
    const level = memberLevel(studio, customer);
    if (level.next) {
      const span = level.next.min - level.tier.min;
      progress = span > 0 ? (span - level.next.remaining) / span : 1;
    }
  }
  return {
    bg: settings.themeColor,
    accent: studio.accentColor,
    engine: settings.engine,
    balance: customer.balance,
    stampCount: settings.stampCount,
    rewardReady: availableRewards > 0,
    progress,
  };
}

export function heroUrlFor(baseUrl: string, slug: string, customerId: string, input: HeroInput) {
  return `${baseUrl}/api/public/wallet/${encodeURIComponent(slug)}/card/${walletCardToken(customerId)}/hero.png?v=${heroVersion(input)}`;
}

function passExtras(settings: any, customer: any, hero?: { baseUrl: string; slug: string | null; availableRewards: number }): PassExtras {
  const studio = studioOf(settings);
  const lang = settings.waTemplateLang === "ar" ? "ar" : "en";
  const level = studio.tiersOn ? memberLevel(studio, customer) : null;
  return {
    lang,
    engine: settings.engine,
    unit: unitLabel(studio, settings.engine, lang),
    balanceText: balanceLabel(settings.engine, customer.balance, settings.stampCount),
    tierName: level?.tier.name ?? null,
    tierBenefits: level?.tier.benefits || null,
    next: level?.next ? { name: level.next.name, remaining: level.next.remaining } : null,
    code: studio.showCode ? customer.displayCode ?? null : null,
    memberSince: customer.createdAt ? new Date(customer.createdAt).toISOString().slice(0, 10) : null,
    // Google بيحتاج https عام - على localhost مانبعتش صورة
    heroUrl: hero?.slug && /^https:\/\//.test(hero.baseUrl) ? heroUrlFor(hero.baseUrl, hero.slug, customer.id, heroInputFor(settings, customer, hero.availableRewards)) : null,
  };
}

// الغراء بين الداتابيز وGoogle Wallet: بيجهّز بيانات العميل ويبعتها

let cachedRequester: { key: string; requester: GoogleRequester } | null = null;
function getRequester(cfg: GoogleWalletConfig): GoogleRequester {
  const key = `${cfg.issuerId}:${cfg.clientEmail}`;
  if (!cachedRequester || cachedRequester.key !== key) {
    cachedRequester = { key, requester: createGoogleRequester(cfg) };
  }
  return cachedRequester.requester;
}

// عنوان الباك إند العام - Google لازم يقدر يفتح لينك اللوجو من النت.
// الأفضل تحددي PUBLIC_API_BASE_URL في Railway، ولو مش موجود بنستنتجه
// من الـ request نفسه
// (تدقيق COM-13: مابقاش بيثق في الـ Host اللي جاي من الطلب على الإنتاج - utils/public-url.ts)
export function publicBaseUrl(req: Request) {
  return publicApiBaseUrl(req);
}

// بيعمل (أو بيحدّث) Class الشركة وObject العميل عند Google، وبيرجّع
// لينك "Save to Google Wallet". أي فشل بيترمي ويتعامل معاه اللي نادى
export async function createGooglePassLink(args: {
  cfg: GoogleWalletConfig;
  baseUrl: string;
  tenant: { id: string; name: string; slug: string };
  customer: { id: string; name: string; phone: string; memberCode: string; balance: number; displayCode?: string | null; lifetimePoints?: number; manualTierId?: string | null; createdAt?: Date };
}) {
  const { cfg, baseUrl, tenant, customer } = args;
  const settings = await getOrCreateWalletSettings(tenant.id);
  const availableRewards = await prisma.walletReward.count({ where: { customerId: customer.id, status: "AVAILABLE" } });
  const requester = getRequester(cfg);

  await ensureLoyaltyClass(
    requester,
    buildLoyaltyClass({
      issuerId: cfg.issuerId,
      tenantId: tenant.id,
      tenantName: studioOf(settings).storeName || tenant.name,
      themeColor: settings.themeColor,
      logoUrl: `${baseUrl}/api/public/wallet/${tenant.slug}/logo.png`,
      lang: settings.waTemplateLang === "ar" ? "ar" : "en",
    })
  );

  await upsertLoyaltyObject(
    requester,
    buildLoyaltyObject({
      issuerId: cfg.issuerId,
      tenantId: tenant.id,
      customer,
      stampCount: settings.stampCount,
      rewardText: settings.rewardText,
      availableRewards,
      extras: passExtras(settings, customer, { baseUrl, slug: tenant.slug, availableRewards }),
    })
  );

  return buildSaveToWalletUrl(cfg, objectIdFor(cfg, customer.id));
}

async function syncPass(customerId: string, message?: PassMessage) {
  const cfg = loadGoogleWalletConfig();
  if (!cfg) return;

  const customer = await prisma.walletCustomer.findUnique({ where: { id: customerId } });
  if (!customer) return;

  const settings = await getOrCreateWalletSettings(customer.tenantId);
  const availableRewards = await prisma.walletReward.count({ where: { customerId, status: "AVAILABLE" } });
  const tenant = await prisma.tenant.findUnique({ where: { id: customer.tenantId }, select: { slug: true } });

  await patchLoyaltyObjectState(
    getRequester(cfg),
    objectIdFor(cfg, customerId),
    buildLoyaltyObjectState({
      balance: customer.balance,
      stampCount: settings.stampCount,
      rewardText: settings.rewardText,
      availableRewards,
      extras: passExtras(settings, customer, { baseUrl: publicApiBaseUrl(), slug: tenant?.slug ?? null, availableRewards }),
      message,
    })
  );
}

// تحديث الكارت على موبايل العميل بعد أي تغيير (ختم/هدية/تسليم). بيشتغل
// في الخلفية ومبيعطّلش رد الموظف، وفشله (إنترنت Google مثلًا) مش بيكسر
// عملية الختم الحقيقية اللي اتسجّلت في الداتابيز بالفعل
export function queuePassSync(customerId: string, message?: PassMessage) {
  syncPass(customerId, message).catch((err) => {
    console.error("[google-wallet] pass sync failed:", err?.message ?? err);
  });
}
