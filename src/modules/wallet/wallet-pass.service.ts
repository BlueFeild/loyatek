import crypto from "node:crypto";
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

import { balanceLabel, memberBenefits, studioOf, unitLabel } from "./wallet-studio";
import { memberLevel } from "./wallet-members";
import { HeroInput, heroVersion, renderHeroPng } from "./hero-image";
import { roundLogoPng } from "./apple-wallet/apple-pass.art";
import { solidColorPng } from "./png";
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
    benefits: memberBenefits(level, lang),
    next: level?.next ? { name: level.next.name, remaining: level.next.remaining } : null,
    code: studio.showCode ? customer.displayCode ?? null : null,
    memberName: customer.name ?? null,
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

function classFor(cfg: GoogleWalletConfig, baseUrl: string, tenant: { id: string; name: string; slug: string }, settings: any) {
  const studio = studioOf(settings);
  // Google بتحتفظ بالصورة حسب الرابط، فالرابط بيتغير لما اللوجو يتغير
  const v = crypto.createHash("sha1").update(`round1:${settings.logoDataUrl ?? settings.themeColor}`).digest("hex").slice(0, 12);
  return buildLoyaltyClass({
    issuerId: cfg.issuerId,
    tenantId: tenant.id,
    tenantName: studio.storeName || tenant.name,
    themeColor: settings.themeColor,
    logoUrl: `${baseUrl}/api/public/wallet/${tenant.slug}/logo.png?round=1&v=${v}`,
    lang: settings.waTemplateLang === "ar" ? "ar" : "en",
    title: studio.serviceTitle,
  });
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
    classFor(cfg, baseUrl, tenant, settings)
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

async function syncPass(customerId: string, message?: PassMessage, req?: GoogleRequester, cfg = loadGoogleWalletConfig()) {
  if (!cfg) return;

  const customer = await prisma.walletCustomer.findUnique({ where: { id: customerId } });
  if (!customer) return;

  const settings = await getOrCreateWalletSettings(customer.tenantId);
  const availableRewards = await prisma.walletReward.count({ where: { customerId, status: "AVAILABLE" } });
  const tenant = await prisma.tenant.findUnique({ where: { id: customer.tenantId }, select: { slug: true } });

  await patchLoyaltyObjectState(
    req ?? getRequester(cfg),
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

// التاجر حفظ شكل جديد: نحدّث شكل الشركة عند Google وبعده كل البطاقات المضافة (اللي مش مضافة = 404 وبنعدّيها).
// حفظ تاني أثناء التحديث = جولة واحدة كمان في الآخر، مش اتنين مع بعض
const designSync = new Map<string, "running" | "again">();
export async function syncGoogleDesign(tenantId: string, req?: GoogleRequester, cfg = loadGoogleWalletConfig()) {
  if (!cfg) return;
  if (designSync.has(tenantId)) { designSync.set(tenantId, "again"); return; }
  designSync.set(tenantId, "running");
  try {
    do {
      designSync.set(tenantId, "running");
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, slug: true } });
      if (!tenant?.slug) return;
      const customers = await prisma.walletCustomer.findMany({ where: { tenantId }, select: { id: true }, orderBy: { createdAt: "desc" } });
      if (!customers.length) return;
      const baseUrl = publicApiBaseUrl();
      const settings = await getOrCreateWalletSettings(tenantId);
      await ensureLoyaltyClass(req ?? getRequester(cfg), classFor(cfg, baseUrl, { id: tenant.id, name: tenant.name, slug: tenant.slug }, settings));
      let failed = 0;
      for (const c of customers) {
        try { await syncPass(c.id, undefined, req, cfg); failed = 0; } catch (e) { if (++failed >= 5) throw e; }
      }
    } while (designSync.get(tenantId) === "again");
  } finally {
    designSync.delete(tenantId);
  }
}
export function queueGoogleDesignSync(tenantId: string) {
  syncGoogleDesign(tenantId).catch((err) => console.error("[google-wallet] design sync failed:", err?.message ?? err));
}

// معاينة الاستوديو لبطاقة Google: نفس البيانات اللي بتتبعت لـ Google بالظبط
export function googlePreview(tenantName: string, settings: any, sample: { name: string; balance: number; points: number; code: string }) {
  const customer = { name: sample.name, balance: sample.balance, lifetimePoints: sample.points, displayCode: sample.code };
  const studio = studioOf(settings);
  const cls = buildLoyaltyClass({ issuerId: "0", tenantId: "0", tenantName: studio.storeName || tenantName, themeColor: settings.themeColor, logoUrl: "", lang: settings.waTemplateLang === "ar" ? "ar" : "en", title: studio.serviceTitle });
  const extras = passExtras(settings, customer);
  const state = buildLoyaltyObjectState({ balance: sample.balance, stampCount: settings.stampCount, rewardText: settings.rewardText, availableRewards: 0, extras });
  const mods = new Map((state.textModulesData as { id: string; header: string; body: string }[]).map((m) => [m.id, m]));
  const url = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;
  return {
    background: cls.hexBackgroundColor, name: cls.issuerName, title: cls.programName,
    logo: url(roundLogoPng(settings.logoDataUrl) ?? solidColorPng(settings.themeColor)),
    rows: [["points", "tier"], ["benefits"], ["member", "nextTier"]].map((r) => r.map((id) => mods.get(id) ?? null)),
    hero: url(renderHeroPng(heroInputFor(settings, customer, 0))),
    code: extras.code,
  };
}
