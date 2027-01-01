import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireSuperAdmin } from "../../middleware/auth";
import { clearPlatformConfigCache, getPlatformConfig, getRegionalPricing } from "../../utils/platform-config";
import { getRates, payableAmount, rateFor } from "../../utils/money";
import { visitorCountry } from "../../utils/visitor-country";
import { zodMessage } from "../../utils/validation";
import { DEFAULT_SMS_COSTS, FALLBACK_HOME, smsRateOverridesSchema } from "./sms-rates";
import { SMS_MAX_PACKS, smsPacksSchema } from "./sms-packs";
import { smsRates } from "./sms-pricing.service";

// عام (حاسبة صفحة الأسعار): سعر البيع بس - التكلفة والهامش مابيطلعوش بره السوبر أدمن
export const publicSmsRatesRouter = Router();
publicSmsRatesRouter.get("/", async (req, res) => {
  const visitor = visitorCountry(req, req.query.country);
  const [rates, pricing, config] = await Promise.all([smsRates(), getRegionalPricing(visitor.country), getPlatformConfig()]);
  const home = rates.known(visitor.country ?? FALLBACK_HOME);
  res.json({
    country: home,
    // الدول اللي الرسالة ليها بتستهلك أكتر من 1 من رصيد شركة في دولة الزائر
    units: Object.fromEntries(rates.countries().map((c) => [c, rates.units(home, c)] as const).filter(([, n]) => n > 1)),
    currency: pricing.currency,
    usdRate: pricing.usdRate,
    monthlyIncluded: config.smsMonthlyIncluded,
    pricesUsd: Object.fromEntries(rates.countries().map((c) => [c, rates.sell(c)])),
  });
});

async function adminView() {
  const [rates, config, money, qatar] = await Promise.all([smsRates(), getPlatformConfig(), getRates(), getRegionalPricing("QA")]);
  const planUsd = config.pricing.modulePrices.sms;
  return {
    // السوبر أدمن بيشوف ويكتب بالريال القطري (المزوّد بيحاسب بيه). التخزين لسه بالدولار
    qarRate: rateFor("QAR", money),
    // سعر الباقة الشهرية الحقيقي في قطر (له سعر خاص بالريال في أسعار الدول)
    planPriceQar: qatar.currency === "QAR" ? qatar.modulePrices.sms : payableAmount(planUsd, "QAR", money),
    maxPacks: SMS_MAX_PACKS,
    marginPct: config.smsMarginPct,
    monthlyIncluded: config.smsMonthlyIncluded,
    planPriceUsd: planUsd,
    packs: config.smsPacks,
    rows: rates.countries().map((country) => ({
      country,
      costUsd: rates.cost(country),
      defaultCostUsd: DEFAULT_SMS_COSTS[country] ?? null,
      marginPct: config.smsRates[country]?.marginPct ?? null,
      sellUsd: rates.sell(country),
      custom: country in config.smsRates,
    })),
  };
}

export const adminSmsPricingRouter = Router();
adminSmsPricingRouter.use(requireAuth, requireSuperAdmin);
adminSmsPricingRouter.get("/", async (_req, res) => {
  res.json(await adminView());
});

const updateSchema = z.object({
  marginPct: z.number().int().min(0).max(500).optional(),
  monthlyIncluded: z.number().int().min(0).max(100_000).optional(),
  // كل الدول اللي متغيّرة عن الافتراضي (اللي مش موجودة بترجع للافتراضي)
  rates: smsRateOverridesSchema.optional(),
  packs: smsPacksSchema.optional(),
});
adminSmsPricingRouter.put("/", async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: zodMessage(parsed.error) });
  const d = parsed.data;
  const clean = d.rates && Object.fromEntries(Object.entries(d.rates).filter(([, r]) => r.costUsd != null || r.marginPct != null));
  const data = {
    ...(d.marginPct !== undefined ? { smsMarginPct: d.marginPct } : {}),
    ...(d.monthlyIncluded !== undefined ? { smsMonthlyIncluded: d.monthlyIncluded } : {}),
    ...(clean ? { smsRates: clean } : {}),
    ...(d.packs ? { smsPacks: d.packs.map((p) => ({ id: p.id.toLowerCase(), messages: p.messages })) } : {}),
  };
  await prisma.platformSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton", ...data }, update: data });
  clearPlatformConfigCache();
  res.json(await adminView());
});
