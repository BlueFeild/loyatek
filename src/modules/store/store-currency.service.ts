import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../core/errors";
import { CURRENCY_CODES, getRates, isCurrencyCode, rateFor } from "../../utils/money";

// تغيير عملة الشركة من المتجر. الأسعار متخزنة بالدولار، فعندنا طريقتين:
// convert = نفس القيمة (100 دولار -> 364 ريال) · keep = نفس الأرقام (100 دولار -> 100 ريال):
// التاجر كان كاتب أسعاره بعملته أصلًا والعملة كانت غلط. keep بتعيد حساب أسعار المتجر بس، باقي الخدمات بتتحوّل.
export const storeCurrencyInput = z.object({ currency: z.enum(CURRENCY_CODES), prices: z.enum(["keep", "convert"]) }).strict();
export type StoreCurrencyInput = z.infer<typeof storeCurrencyInput>;

const MONEY_KEYS = new Set(["fee", "freeOver", "minOrder", "handlingFee"]);
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

// مبالغ جوه JSON (مناطق التوصيل وطرق الشحن)
export function scaleMoneyJson(value: unknown, factor: number): unknown {
  if (Array.isArray(value)) return value.map((x) => scaleMoneyJson(x, factor));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, MONEY_KEYS.has(k) && typeof v === "number" ? round6(v * factor) : scaleMoneyJson(v, factor)]));
  }
  return value;
}

export class StoreCurrencyService {
  constructor(private readonly db: PrismaClient) {}

  async change(tenantId: string, input: StoreCurrencyInput): Promise<{ displayCurrency: string }> {
    const rates = await getRates();
    await this.db.$transaction(async (tx) => {
      // قفل صف الشركة: ضغطتين في نفس الوقت ميعيدوش الحساب مرتين
      const [row] = await tx.$queryRaw<{ displayCurrency: string }[]>`SELECT "displayCurrency" FROM "tenants" WHERE "id" = ${tenantId} FOR UPDATE`;
      if (!row) throw new AppError(404, "NOT_FOUND", "Company not found");
      const from = isCurrencyCode(row.displayCurrency) ? row.displayCurrency : "USD";
      if (from === input.currency) return;
      await tx.tenant.update({ where: { id: tenantId }, data: { displayCurrency: input.currency } });
      if (input.prices === "keep") await this.rescale(tx, tenantId, rateFor(from, rates) / rateFor(input.currency, rates));
    }, { timeout: 30_000 });
    return { displayCurrency: input.currency };
  }

  private async rescale(tx: Prisma.TransactionClient, tenantId: string, factor: number) {
    const f = new Prisma.Decimal(factor);
    await tx.$executeRaw`UPDATE "store_products" SET "price" = ROUND("price" * ${f}, 6), "comparePrice" = ROUND("comparePrice" * ${f}, 6), "salePrice" = ROUND("salePrice" * ${f}, 6) WHERE "tenantId" = ${tenantId}`;
    await tx.$executeRaw`UPDATE "store_product_variations" SET "price" = ROUND("price" * ${f}, 6), "salePrice" = ROUND("salePrice" * ${f}, 6) WHERE "tenantId" = ${tenantId}`;
    await tx.$executeRaw`UPDATE "store_coupons" SET "amount" = CASE WHEN "kind" = 'PERCENT' THEN "amount" ELSE ROUND("amount" * ${f}, 6) END, "minSpend" = ROUND("minSpend" * ${f}, 6) WHERE "tenantId" = ${tenantId}`;
    const s = await tx.storeSettings.findUnique({ where: { tenantId }, select: { deliveryFee: true, freeDeliveryOver: true, deliveryAreas: true, shippingMethods: true } });
    if (!s) return;
    const json = (v: Prisma.JsonValue) => (v === null ? undefined : (scaleMoneyJson(v, factor) as Prisma.InputJsonValue));
    await tx.storeSettings.update({
      where: { tenantId },
      data: {
        deliveryFee: s.deliveryFee.mul(f).toDecimalPlaces(6),
        freeDeliveryOver: s.freeDeliveryOver?.mul(f).toDecimalPlaces(6) ?? null,
        deliveryAreas: json(s.deliveryAreas),
        shippingMethods: json(s.shippingMethods),
      },
    });
  }
}
