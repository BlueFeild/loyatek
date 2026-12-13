import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/db";
import { requireAuth, requireSuperAdmin } from "../../middleware/auth";
import { clearPlatformConfigCache, getPlatformConfig, getRegionalPricing } from "../../utils/platform-config";
import { visitorCountry } from "../../utils/visitor-country";
import { zodMessage } from "../../utils/validation";
import { DEFAULT_SMS_COSTS, FALLBACK_HOME, smsRateOverridesSchema } from "./sms-rates";
import { smsPacksSchema } from "./sms-packs";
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
  const [rates, config] = await Promise.all([smsRates(), getPlatformConfig()]);
  return {
    marginPct: config.smsMarginPct,
    monthlyIncluded: config.smsMonthlyIncluded,
    planPriceUsd: config.pricing.modulePrices.sms,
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
