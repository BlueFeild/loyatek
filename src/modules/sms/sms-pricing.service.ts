import { prisma } from "../../config/db";
import { getPlatformConfig } from "../../utils/platform-config";
import { FALLBACK_HOME, smsCountryForPhone, SmsRates } from "./sms-rates";

// توصيل التسعير بقاعدة البيانات: دولة الشركة (sms_settings.homeCountry) + إعدادات السوبر أدمن
export async function smsRates(): Promise<SmsRates> {
  const c = await getPlatformConfig();
  return new SmsRates(c.smsRates, c.smsMarginPct);
}

export async function smsHome(tenantId: string): Promise<string | null> {
  const s = await prisma.smsSettings.findUnique({ where: { tenantId }, select: { homeCountry: true } });
  return s?.homeCountry ?? null;
}

// أول شراء بيثبّت دولة الشركة: كل الباقات اللي بعد كده بسعر الدولة دي، والرصيد كله بنفس القيمة
export async function fixSmsHome(tenantId: string, country: string | null): Promise<string> {
  const home = (await smsRates()).known(country ?? FALLBACK_HOME);
  try {
    await prisma.smsSettings.upsert({ where: { tenantId }, create: { tenantId, homeCountry: home }, update: {} });
  } catch (err) {
    // طلبين أول مرة في نفس اللحظة: التاني بيلاقي الصف موجود
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
  await prisma.smsSettings.updateMany({ where: { tenantId, homeCountry: null }, data: { homeCountry: home } });
  return (await smsHome(tenantId)) ?? home;
}

// عدد الرسايل اللي بتتخصم من الرصيد = أجزاء الرسالة × وزن دولة المستلم
export type SmsUnitCounter = (phone: string, segments: number) => number;
export async function smsUnitCounter(tenantId: string): Promise<SmsUnitCounter> {
  const [rates, home] = await Promise.all([smsRates(), smsHome(tenantId)]);
  return (phone, segments) => segments * rates.units(home ?? FALLBACK_HOME, smsCountryForPhone(phone));
}
