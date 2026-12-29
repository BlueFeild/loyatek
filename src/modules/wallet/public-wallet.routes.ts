import { Router } from "express";
import { phoneMatch } from "../../utils/phone";
import { z } from "zod";
import { prisma } from "../../config/db";
import { getOrCreateWalletSettings } from "./wallet.service";
import { isModuleLive } from "../../utils/platform-config";
import { loadGoogleWalletConfig } from "./google-wallet.service";
import { createGooglePassLink, heroInputFor, publicBaseUrl } from "./wallet-pass.service";
import { heroVersion, renderHeroPng } from "./hero-image";
import { solidColorPng } from "./png";
import { zodMessage } from "../../utils/validation";
import { readWalletCardToken, walletCardToken, walletCardView } from "./wallet-card";
import { sendCardLink } from "./wallet-notify";
import { createMember } from "./wallet-members";
import { publicStudio, studioOf } from "./wallet-studio";
import { SlidingWindowLimiter, envNumber } from "../../utils/rate-limit";
import { clientIp, visitorCountry } from "../../utils/visitor-country";
import { roundLogoPng } from "./apple-wallet/apple-pass.art";
import { appleWallet } from "./apple-wallet/apple-wallet.wiring";
import { assertWaLogin, needsWaLogin } from "../wa-login/wa-login-pages";

// تسجيل + "ابعتلي كارتي" بيبعت واتساب - حد لكل جهاز
const joinLimiter = new SlidingWindowLimiter(envNumber("WALLET_JOINS_PER_10MIN", 10), 10 * 60_000);

// راوتر عام بالكامل - العميل بينضم لبرنامج الولاء بنفسه من غير حساب،
// بالظبط زي منطق الكتالوج والحجز العامين
export const publicWalletRouter = Router();

// نفس بحث الحجوزات بس على عمود phone
function walletPhoneMatch(phone: string) {
  const m: any = phoneMatch(phone);
  return m.OR ? { OR: m.OR.map((x: any) => ({ phone: x.customerPhone })) } : { phone: m.customerPhone };
}

async function findTenantBySlug(slug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  // نفس منطق الكتالوج والحجز - الرابط العام يشتغل بس لو مشترك فعليًا
  // وماكانش انتهى الاشتراك
  // شغال = اشتراك (شامل أيام السماح) والحساب مش موقوف
  if (!tenant || !(await isModuleLive(tenant, "wallet"))) return null;
  return tenant;
}

publicWalletRouter.get("/:slug/settings", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Loyalty program not found" });

  const settings = await getOrCreateWalletSettings(tenant.id);
  // اسم المحل + بلد الزائر (كود الدولة في خانة الرقم يبدأ بيه)
  // حقول العرض بس - إعدادات الرسايل والأكواد مابتطلعش للعميل
  const { studio: _s, codeSeq: _c, waNotify: _w, waTemplateLang: _l, allowOverrides: _a, tenantId: _t, ...view } = settings as any;
  const studio = publicStudio(studioOf(settings));
  res.json({ ...view, studio, googleWallet: !!loadGoogleWalletConfig(), businessName: studio.storeName || tenant.name, country: visitorCountry(req, null), whatsappLogin: { required: await needsWaLogin(tenant, "wallet") }, appleWallet: appleWallet().enabled() });
});

// صفحة "كارتي": الأختام + الهدية + الـ QR (اللينك نفسه هو الإثبات)
publicWalletRouter.get("/:slug/card/:token", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Loyalty program not found" });
  const id = readWalletCardToken(req.params.token);
  const card = id ? await walletCardView(tenant.id, id) : null;
  if (!card) return res.status(404).json({ error: "We couldn't find this card", code: "CARD_NOT_FOUND" });
  let googleWalletUrl: string | null = null;
  const cfg = loadGoogleWalletConfig();
  const customer = cfg ? await prisma.walletCustomer.findUnique({ where: { id: id! } }) : null;
  if (cfg && customer) {
    try {
      googleWalletUrl = await createGooglePassLink({ cfg, baseUrl: publicBaseUrl(req), tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug ?? req.params.slug }, customer });
    } catch (e: any) {
      console.error("[google-wallet] card page link:", e?.message ?? e);
    }
  }
  res.set("Cache-Control", "no-store");
  res.json({ ...card, googleWalletUrl, appleWallet: appleWallet().enabled() });
});

// صورة الـ hero العريضة لبطاقة Google Wallet (الأختام بألوان البطاقة) - Google بيجيبها من هنا.
// نفس حماية "كارتي" (توكن HMAC)، والـ ETag بيتغيّر مع الرصيد
publicWalletRouter.get("/:slug/card/:token/hero.png", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).end();
  const id = readWalletCardToken(req.params.token);
  const customer = id ? await prisma.walletCustomer.findFirst({ where: { id, tenantId: tenant.id } }) : null;
  if (!customer) return res.status(404).end();
  const [settings, rewards] = await Promise.all([
    getOrCreateWalletSettings(tenant.id),
    prisma.walletReward.count({ where: { tenantId: tenant.id, customerId: customer.id, status: "AVAILABLE" } }),
  ]);
  const input = heroInputFor(settings, customer, rewards);
  const etag = `"${heroVersion(input)}"`;
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "public, max-age=300");
  if (req.headers["if-none-match"] === etag) return res.status(304).end();
  res.setHeader("Content-Type", "image/png");
  res.send(renderHeroPng(input));
});

// "Add to Apple Wallet": ملف .pkpass موقّع للعميل صاحب اللينك (نفس حماية صفحة "كارتي")
publicWalletRouter.get("/:slug/card/:token/apple.pkpass", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Loyalty program not found" });
  const id = readWalletCardToken(req.params.token);
  if (!id) return res.status(404).json({ error: "We couldn't find this card", code: "CARD_NOT_FOUND" });
  if (!appleWallet().enabled()) return res.status(404).json({ error: "Apple Wallet isn't available yet", code: "APPLE_WALLET_OFF" });
  let pass: { file: Buffer; lastModified: Date } | null = null;
  try {
    pass = await appleWallet().passForCustomer(tenant.id, id);
  } catch (e: any) {
    console.error("[apple-wallet] couldn't build pass:", e?.message ?? e);
    return res.status(503).json({ error: "Apple Wallet isn't working right now — please try again later.", code: "APPLE_WALLET_FAILED" });
  }
  if (!pass) return res.status(404).json({ error: "We couldn't find this card", code: "CARD_NOT_FOUND" });
  res.set("Cache-Control", "no-store");
  res.set("Content-Disposition", 'attachment; filename="loyalty-card.pkpass"');
  res.set("Last-Modified", pass.lastModified.toUTCString());
  res.type("application/vnd.apple.pkpass").send(pass.file);
});

const joinSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z.string().trim().min(4).max(30),
  waLoginToken: z.string().max(2000).optional(),
  consent: z.boolean().optional(),
});

publicWalletRouter.post("/:slug/join", async (req, res) => {
  if (joinLimiter.hit(clientIp(req))) return res.status(429).json({ error: "Too many tries from this device — please wait a few minutes.", code: "RATE_LIMITED" });
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).json({ error: "Loyalty program not found" });

  const parsed = joinSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });

  // التاجر طالب الموافقة على الشروط (بنسجّل وقت الموافقة)
  if (studioOf(await getOrCreateWalletSettings(tenant.id)).consentRequired && !parsed.data.consent) {
    return res.status(400).json({ error: "Please agree to the terms and conditions first.", code: "CONSENT_REQUIRED" });
  }

  // التاجر طالب تأكيد رقم الواتساب قبل الاشتراك
  await assertWaLogin(tenant, "wallet", parsed.data.waLoginToken, parsed.data.phone);

  // نفس الرقم متسجل قبل كده (حتى لو من غير كود الدولة)
  const already = await prisma.walletCustomer.findFirst({ where: { tenantId: tenant.id, ...walletPhoneMatch(parsed.data.phone) } });
  // مشترك قبل كده: مانطلّعش بياناته على الشاشة - بنبعتله لينك كارته على الواتساب بتاعه
  if (already) {
    const sent = await sendCardLink(tenant.id, already.id, { rejoin: true }).catch(() => "failed" as const);
    const onWhatsapp = sent === "template" || sent === "text" || sent === "recently_sent";
    return res.status(409).json({
      error: onWhatsapp ? "You're already a member — we sent your card link to your WhatsApp." : "You're already a member. Ask the staff to send you your card link.",
      code: "ALREADY_MEMBER",
      sentOnWhatsapp: onWhatsapp,
    });
  }

  try {
    const customer = await createMember(tenant.id, { name: parsed.data.name, phone: parsed.data.phone, consentAt: parsed.data.consent ? new Date() : null });

    // لو Google Wallet متظبط على السيرفر بنجهّز للعميل لينك "Save to Google
    // Wallet" فعلي. لو مش متظبط أو فشل، التسجيل نفسه بيعدّي عادي والعميل
    // لسه معاه الـ QR (memberCode) يورّيه للموظف
    let googleWalletUrl: string | null = null;
    const cfg = loadGoogleWalletConfig();
    if (cfg) {
      try {
        googleWalletUrl = await createGooglePassLink({
          cfg,
          baseUrl: publicBaseUrl(req),
          tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug ?? req.params.slug },
          customer,
        });
      } catch (walletErr: any) {
        console.error("[google-wallet] couldn't create pass link:", walletErr?.message ?? walletErr);
      }
    }

    // memberCode بيترجع هنا مرة واحدة بس، للشخص اللي لسه سجّل بنفسه
    res.status(201).json({
      id: customer.id,
      name: customer.name,
      phone: customer.phone,
      balance: customer.balance,
      tier: customer.tier,
      memberCode: customer.memberCode,
      displayCode: customer.displayCode,
      googleWalletUrl,
      // لينك "كارتي" الثابت (بيتحفظ على الموبايل + بيتبعت على الواتساب)
      cardToken: walletCardToken(customer.id),
    });
    // لينك الكارت على الواتساب (لو مفعّل) - مانستناهوش
    void sendCardLink(tenant.id, customer.id).catch(() => {});
  } catch (err: any) {
    if (err.code === "P2002") {
      return res.status(400).json({ error: "This phone number is already registered in the loyalty program" });
    }
    throw err;
  }
});

// كان فيه بحث عام برقم التليفون بيرجّع اسم العميل ورصيده لأي حد (تدقيق COM-08).
// محدش في الواجهة بيستخدمه → اتقفل؛ العميل بيشوف كارته من لينك الكارت نفسه
publicWalletRouter.get("/:slug/lookup", (_req, res) => {
  res.status(410).json({ error: "This lookup is no longer available" });
});

// لوجو الشركة كصورة عامة - Google Wallet بيجيبها من الرابط ده. لو
// الشركة رافعة PNG/JPEG/GIF بنرجّعها، غير كده مربع بلون الشركة
publicWalletRouter.get("/:slug/logo.png", async (req, res) => {
  const tenant = await findTenantBySlug(req.params.slug);
  if (!tenant) return res.status(404).end();

  const settings = await getOrCreateWalletSettings(tenant.id);
  const match = settings.logoDataUrl ? /^data:(image\/(?:png|jpeg|gif));base64,(.+)$/s.exec(settings.logoDataUrl) : null;

  res.setHeader("Cache-Control", "public, max-age=300");
  // Google بتقص اللوجو دايرة، فبنسيب هامش حواليه عشان الكتابة ماتتقطعش
  if (req.query.round) {
    try {
      const png = roundLogoPng(settings.logoDataUrl);
      if (png) return res.type("image/png").send(png);
    } catch (e: any) {
      console.warn("[google-wallet] round logo:", e?.message ?? e);
    }
  }
  if (match) {
    res.setHeader("Content-Type", match[1]);
    return res.send(Buffer.from(match[2], "base64"));
  }
  res.setHeader("Content-Type", "image/png");
  res.send(solidColorPng(settings.themeColor));
});
