import { defaultBrand } from "../../utils/default-brand";
import { Prisma } from "@prisma/client";
import { menuItemFinalPrice } from "./menu-pricing";
import { prisma } from "../../config/db";
import { getOrCreateWhatsappSettings, sendWhatsappTextMessage } from "../whatsapp/whatsapp.service";
import { sendOrderReceivedTemplate } from "./order-whatsapp";
import { renderMessageTemplate } from "../../utils/messageTemplate";
import { createNotification } from "../notifications/notifications.service";
import { startTenantPayment, getTenantPaymentMethods, verifyTenantGatewayPayment } from "../checkout/myfatoorah";
import { chargeFor, confirmsOnOrder, isTransfer, paymentInstructionsFor, pickPaymentMethod, type PaymentMethod } from "../payment-settings/payment-methods";
import { formatUsdAs, getTenantMoney } from "../../utils/money";
import { notifyAwaitingTransfer } from "../payment-proof/payment-proof.wiring";
import { isValidEmail, sendEmail } from "../../utils/email";
import { emitEvent } from "../integrations/events";
import { orderEventData } from "../integrations/event-data";
import { promoCodes } from "../promo/promo.wiring";
import { assertTenantOwns } from "../../utils/tenant-owned";
import { zeroOnUniqueClash } from "../../utils/prisma-errors";
import { nextOrderNumber } from "./kitchen";
import { AUTO_GATEWAYS, askGateway, forEachPage, recheckCancelled } from "../payments/unpaid-sweep";
import { MenuOptionError, optionsText, readOptionGroups, resolveOptions, type PickedOptions } from "./menu-options";
import { isSoldOut, menuOpenState, menuTimezone } from "./menu-hours";
import { AppError } from "../../core/errors";
import { formatEventLocal, CateringError, cateringLinePrice, cateringTypeLabel, checkEventTime, checkPeople, pickAddons, pickTier, readCatering, tierLabel } from "./catering";

// توقيت المحل: إعداد المنيو، وإلا توقيت صفحة الحجز، وإلا قطر
export async function catalogTimezone(tenantId: string, own?: string | null) {
  if (own) return menuTimezone(own);
  const b = await prisma.bookingSettings.findUnique({ where: { tenantId }, select: { timezone: true } }).catch(() => null);
  return menuTimezone(null, b?.timezone);
}

// المنيو بياخد طلبات دلوقتي؟ (مواعيد + إيقاف مؤقت)
export async function catalogOpenState(settings: { tenantId: string; openingHours: unknown; ordersPausedUntil: Date | null; timezone: string | null }, now: Date = new Date()) {
  return menuOpenState({ hours: settings.openingHours, pausedUntil: settings.ordersPausedUntil, tz: await catalogTimezone(settings.tenantId, settings.timezone) }, now);
}

export async function getOrCreateCatalogSettings(tenantId: string) {
  const existing = await prisma.catalogSettings.findUnique({ where: { tenantId } });
  if (existing) return existing;
  // طلبين في نفس اللحظة أول مرة: اللي يتأخر يقرا الصف اللي اتعمل
  try {
    return await prisma.catalogSettings.create({ data: { tenantId, brandName: await defaultBrand(tenantId) } });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
    return prisma.catalogSettings.findUniqueOrThrow({ where: { tenantId } });
  }
}

interface UpdateCatalogSettingsInput {
  brandName?: string;
  brandLogoDataUrl?: string | null;
  menuLayout?: string;
  dineInEnabled?: boolean;
  pickupEnabled?: boolean;
  tableNames?: string[];
  merchantEmail?: string;
  kitchenWhatsapp?: string;
  prepTime?: number;
  themeColor?: string;
  paymentRequired?: boolean;
  posLink?: string;
  waMerchantTemplate?: string;
  waCustomerTemplate?: string;
  waTemplateLang?: string;
  currency?: string;
  pageTemplate?: string;
  pageFont?: string;
  coverDataUrl?: string | null;
  pageStyle?: Record<string, unknown> | null;
  openingHours?: Record<string, unknown> | null;
  timezone?: string | null;
}

export async function updateCatalogSettings(tenantId: string, data: UpdateCatalogSettingsInput) {
  await getOrCreateCatalogSettings(tenantId);
  const { pageStyle, openingHours, ...rest } = data;
  return prisma.catalogSettings.update({
    where: { tenantId },
    // Json: null لازم يتبعت Prisma.DbNull
    data: {
      ...rest,
      ...(pageStyle !== undefined ? { pageStyle: pageStyle === null ? Prisma.DbNull : (pageStyle as Prisma.InputJsonValue) } : {}),
      ...(openingHours !== undefined ? { openingHours: openingHours === null ? Prisma.DbNull : (openingHours as Prisma.InputJsonValue) } : {}),
    },
  });
}

interface OrderItemInput {
  menuItemId: string;
  quantity: number;
  // اختيارات الصنف (الحجم/الإضافات)
  options?: PickedOptions;
  // باكدج كاترينج: عدد الأشخاص (الكمية بتبقى 1)
  people?: number;
  // باكدج بأسعار كميات: الكمية المختارة + الإضافات
  tierId?: string;
  addonIds?: string[];
}

interface CreateOrderInput {
  tenantId: string;
  branchId: string;
  mode: "DINE_IN" | "PICKUP";
  tableLabel?: string;
  readyTime?: number;
  customerName: string;
  customerPhone: string;
  items: OrderItemInput[];
  redirectionUrlBase?: string;
  paymentMethodId?: string;
  // ملاحظة العميل للمطبخ ("من غير بصل") - بتظهر على شاشة المطبخ
  note?: string;
  // كود خصم من المنيو العام (modules/promo) - الخصم بيتحسب هنا بس
  promoCode?: string;
  // الطلبات من المنيو العام بتحترم المواعيد والإيقاف المؤقت (طلب التاجر من الداشبورد لأ)
  enforceOpenHours?: boolean;
  // ميعاد المناسبة (لطلب فيه كاترينج) بتوقيت المحل
  eventDate?: string;
  eventTime?: string;
  // الكاترينج مقفول للعملاء (مش مدفوع أو التاجر مخفيه) → أي باكدج = 403
  cateringAllowed?: boolean;
  // طلب من صفحة الكاترينج المستقلة: كل الأصناف لازم تكون باكدجات كاترينج
  cateringOnly?: boolean;
}

// إشعار داخلي حقيقي للمطعم إن أوردر جديد وصل - بيظهر فورًا لو الدفع مش
// مفعّل، أو بس بعد ما الدفع الحقيقي يتأكد لو مفعّل (عشان المطبخ ميبدأش
// يجهّز أوردر لسه ما اتدفعش)
async function notifyNewOrder(order: { isCatering?: boolean; eventAt?: Date | null; people?: number | null; id: string; orderNumber?: number | null; note?: string | null; customerName: string; customerPhone?: string | null; mode: string; tableLabel: string | null; totalAmount: any; items: { id: string; name?: string; quantity?: number; options?: unknown }[] }, tenantId: string) {
  const modeLabel = order.mode === "DINE_IN" ? (order.tableLabel ? `Table ${order.tableLabel}` : "Dine-in") : "Pickup";
  const settings = await getOrCreateCatalogSettings(tenantId);
  // الإجمالي متخزن بالدولار - بيتعرض بعملة الشركة ("QAR 25.00")
  const money = await getTenantMoney(tenantId);
  const total = formatUsdAs(order.totalAmount, money.currency, money.rates);
  await createNotification({
    tenantId,
    type: "CATALOG_ORDER",
    title: order.isCatering ? "New catering order" : "New order received",
    body: `${order.customerName} — ${modeLabel} — ${order.items.length} item(s) — ${total}`,
    link: "/catalog",
  });

  const tz = await catalogTimezone(tenantId, settings.timezone);
  const cateringLine = order.isCatering && order.eventAt
    ? `🍱 Catering — ${order.people ? `${order.people} people — ` : ""}event ${formatEventLocal(order.eventAt, tz)}\n`
    : "";
  const items = cateringLine + order.items.map((i) => { const o = optionsText(i.options); const pp = (i as { people?: number | null }).people; return `${i.quantity ?? 1}× ${i.name ?? ""}${pp ? ` — ${pp} people` : ""}${o ? ` (${o})` : ""}`; }).join("\n") + (order.note ? "\n📝 " + order.note : "");

  // إيميل للتاجر (Merchant email في إعدادات المنيو) - لو Resend متظبط في Railway
  if (isValidEmail(settings.merchantEmail)) {
    await sendEmail(
      settings.merchantEmail,
      `New order — ${order.customerName} · ${modeLabel} · ${total}`,
      renderMessageTemplate(settings.waMerchantTemplate, { name: order.customerName, mode: modeLabel, items, total, prep: settings.prepTime }) ||
        `New order from ${order.customerName} (${modeLabel})\n\n${items}\n\nTotal: ${total}`
    ).catch(() => {});
  }

  // رسائل واتساب بالنص اللي كتبه التاجر (للمطبخ وللعميل) - best effort،
  // فشلها مايوقفش الأوردر
  try {
    const wa = await getOrCreateWhatsappSettings(tenantId);
    if (!(wa.isConnected && wa.metaAccessToken && wa.metaPhoneNumberId)) return;
    const vars = {
      number: order.orderNumber ? `#${order.orderNumber}` : "",
      name: order.customerName,
      mode: modeLabel,
      items,
      total,
      prep: settings.prepTime,
    };
    const digits = (v: string) => v.replace(/[^\d]/g, "");
    if (settings.kitchenWhatsapp && settings.waMerchantTemplate.trim()) {
      await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, digits(settings.kitchenWhatsapp), renderMessageTemplate(settings.waMerchantTemplate, vars));
    }
    if (order.customerPhone && settings.waCustomerTemplate.trim()) {
      // القالب المعتمد بيوصل لأي رقم؛ نص التاجر بيوصل بس جوه نافذة الـ24 ساعة
      const viaTemplate = await sendOrderReceivedTemplate({ ...order, tenantId, customerPhone: order.customerPhone }, total);
      if (!viaTemplate?.ok) {
        await sendWhatsappTextMessage(wa.metaAccessToken, wa.metaPhoneNumberId, digits(order.customerPhone), renderMessageTemplate(settings.waCustomerTemplate, vars));
      }
    }
  } catch {
    // ignore
  }
}

// إنشاء طلب حقيقي - بياخد أسعار الأصناف الحقيقية من قاعدة البيانات وقت
// الطلب (مش من الفرونت إند)، عشان محدش يقدر يغيّر السعر من عنده
// أوردر جديد + حدث order.created للـ webhooks الخارجية
export async function createOrder(input: CreateOrderInput) {
  const order = await createOrderInner(input);
  emitEvent(input.tenantId, "order.created", orderEventData(order));
  return order;
}

async function createOrderInner(input: CreateOrderInput) {
  // الفرع لازم يكون تبع نفس الشركة (الأصناف متفلترة بالـ tenantId تحت)
  await assertTenantOwns(input.tenantId, { branchIds: [input.branchId] });

  const [menuItems, settings] = await Promise.all([
    prisma.menuItem.findMany({
      where: { tenantId: input.tenantId, id: { in: input.items.map((i) => i.menuItemId) } },
      // من غير صورة الصنف (OPS-R-13)
      select: { id: true, name: true, price: true, discountPct: true, discountEndsAt: true, options: true, soldOut: true, soldOutUntil: true, catering: true, hidden: true },
    }),
    getOrCreateCatalogSettings(input.tenantId),
  ]);

  // نفس الصنف ممكن يتكرر بأكتر من اختيار (لاتيه كبير + لاتيه صغير)
  if (menuItems.length !== new Set(input.items.map((i) => i.menuItemId)).size) {
    throw new Error("One or more menu items were not found");
  }

  const now = new Date();
  if (input.enforceOpenHours) {
    const state = await catalogOpenState(settings, now);
    if (state.reason === "paused") throw new AppError(409, "ORDERS_PAUSED", "We're very busy right now and paused new orders for a few minutes. Please try again soon.");
    if (state.reason === "closed") throw new AppError(409, "MENU_CLOSED", "We're closed now, so we can't take orders. Please come back during our opening hours.");
  }
  let maxPrep = -1;
  let cateringPeople = 0;
  const lines = input.items.map((line) => {
    const item = menuItems.find((m: (typeof menuItems)[number]) => m.id === line.menuItemId)!;
    const catering = readCatering(item.catering);
    if (catering && input.cateringAllowed === false) throw new AppError(403, "CATERING_LOCKED", "Catering isn't available on this menu right now.");
    if (!catering && input.cateringOnly) throw new AppError(400, "NOT_CATERING", "Only catering packages can be ordered here.");
    if (item.hidden && !catering) throw new AppError(409, "ITEM_HIDDEN", `Sorry, ${item.name} isn't available right now. Please remove it from your order.`);
    if (isSoldOut(item, now)) throw new AppError(409, "ITEM_SOLD_OUT", `Sorry, ${item.name} is sold out right now. Please remove it from your order.`);
    let picked: { chosen: { group: string; choice: string; price: number }[]; extraUsd: number };
    try {
      picked = resolveOptions(item.name, readOptionGroups(item.options), line.options);
    } catch (e) {
      if (e instanceof MenuOptionError) throw new AppError(400, "BAD_OPTIONS", e.message);
      throw e;
    }
    // السعر بعد الخصم الشغال (الخصم المنتهي = السعر الكامل) + الإضافات - من قاعدة البيانات بس
    if (catering) {
      let people: number | null = null;
      let tier: ReturnType<typeof pickTier> | null = null;
      let addons: ReturnType<typeof pickAddons> = [];
      try {
        if (catering.pricing === "tiers") {
          tier = pickTier(item.name, catering, line.tierId);
          if (catering.unit === "guests") people = tier.qty;
        } else people = checkPeople(item.name, catering, line.people);
        addons = pickAddons(item.name, catering, line.addonIds);
      } catch (e) {
        if (e instanceof CateringError) throw new AppError(400, e.code, e.message);
        throw e;
      }
      maxPrep = Math.max(maxPrep, catering.prepHours);
      cateringPeople += people ?? 0;
      // الخصم على سعر الكمية/الباقة، والإضافات بسعرها كامل
      const main = tier ? menuItemFinalPrice({ ...item, price: tier.price }, now) + picked.extraUsd : cateringLinePrice(catering, menuItemFinalPrice(item, now), picked.extraUsd, people ?? 1);
      const linePrice = Math.round((main + addons.reduce((s, a) => s + a.price, 0)) * 1e6) / 1e6;
      const chosen = [
        ...(tier ? [{ group: "Size", choice: tierLabel(catering, tier.qty), price: tier.price }] : []),
        ...picked.chosen,
        ...addons.map((a) => ({ group: "Add-ons", choice: a.name, price: a.price })),
      ];
      return { menuItemId: item.id, name: `${item.name} (${cateringTypeLabel(catering)})`, price: linePrice, quantity: 1, people, ...(chosen.length ? { options: chosen as unknown as Prisma.InputJsonValue } : {}) };
    }
    const price = Math.round((menuItemFinalPrice(item, now) + picked.extraUsd) * 1e6) / 1e6;
    return { menuItemId: item.id, name: item.name, price, quantity: line.quantity, ...(picked.chosen.length ? { options: picked.chosen as unknown as Prisma.InputJsonValue } : {}) };
  });

  // طلب فيه كاترينج: ميعاد المناسبة لازم يكون بعد ساعات التحضير (أكبر رقم) بتوقيت المحل
  let eventAt: Date | null = null;
  if (maxPrep >= 0) {
    try {
      eventAt = checkEventTime(input.eventDate, input.eventTime, await catalogTimezone(input.tenantId, settings.timezone), maxPrep, now);
    } catch (e) {
      if (e instanceof CateringError) throw new AppError(400, e.code, e.message);
      throw e;
    }
  }

  const subtotal = Math.round(lines.reduce((sum, l) => sum + Number(l.price) * l.quantity, 0) * 1e6) / 1e6;
  // كود الخصم على إجمالي الطلب (بعد خصومات الأصناف). كود غلط/منتهي = 400 برسالة واضحة
  const promo = input.promoCode?.trim() ? await promoCodes.resolve(input.tenantId, "menu", input.promoCode, subtotal, now) : null;
  const totalAmount = promo ? promo.totalUsd : subtotal;
  const paymentOn = settings.paymentRequired && totalAmount > 0;

  // بنختار طريقة الدفع قبل ما الأوردر يتحفظ - اختيار غلط = رسالة واضحة
  let method: PaymentMethod | null = null;
  if (paymentOn) {
    const methods = await getTenantPaymentMethods(input.tenantId);
    if (methods.length === 0) throw new Error("This store hasn't set up a payment method yet.");
    method = pickPaymentMethod(methods, input.paymentMethodId);
    if (!method) throw new Error("Please choose one of the available payment methods.");
  }

  const orderNumber = await nextOrderNumber(input.tenantId);
  // الطلب + استخدام الكود في transaction واحدة (آخر استخدام راح لحد تاني = الطلب مايتحفظش)
  const order = await prisma.$transaction(async (tx) => {
    const created = await tx.catalogOrder.create({
      data: {
        tenantId: input.tenantId,
        branchId: input.branchId,
        orderNumber,
        isCatering: eventAt != null,
        eventAt,
        people: eventAt && cateringPeople > 0 ? cateringPeople : null,
        note: input.note?.trim().slice(0, 200) || null,
        mode: input.mode,
        tableLabel: input.tableLabel,
        readyTime: input.readyTime,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        totalAmount,
        promoCode: promo?.code ?? null,
        discountUsd: promo ? promo.discountUsd : null,
        paymentStatus: paymentOn ? "AWAITING_PAYMENT" : "NOT_REQUIRED",
        paymentMethodType: method?.type ?? null,
        paymentMethodLabel: method?.label ?? null,
        items: { create: lines },
      },
      include: { items: true },
    });
    if (promo) await promoCodes.redeem(tx, input.tenantId, "menu", promo, created.id);
    return created;
  });

  // من غير دفع - نفس السلوك القديم بالظبط، إشعار فوري للمطبخ
  if (!paymentOn || !method) {
    await notifyNewOrder(order, input.tenantId);
    return { ...order, paymentUrl: null, paymentError: null, paymentInstructions: null };
  }

  // الإجمالي متخزن بالدولار - العميل بيدفع بعملة الشركة بسعر الصرف الحالي
  const money = await getTenantMoney(input.tenantId);
  // (أو بعملة طريقة الدفع نفسها لو التاجر محددها)
  const charge = chargeFor(method, totalAmount, money);
  const paymentInstructions = paymentInstructionsFor(method, charge, order.id);
  await prisma.catalogOrder.update({ where: { id: order.id }, data: { payAmount: charge.amount, payCurrency: charge.currency } });

  // كاش عند الاستلام: الأوردر بيروح للمطبخ فورًا، والتاجر يدوس
  // "Mark paid" لما يستلم الفلوس
  if (confirmsOnOrder(method.type)) {
    await notifyNewOrder(order, input.tenantId);
    return { ...order, paymentUrl: null, paymentError: null, paymentInstructions };
  }

  // تحويل بنكي: الأوردر مستني لحد ما التاجر يأكد إن التحويل وصل
  if (isTransfer(method.type)) {
    notifyAwaitingTransfer("menu", order.id);
    return { ...order, paymentUrl: null, paymentError: null, paymentInstructions };
  }

  // MyFatoorah أو لينك دفع - الأوردر محفوظ فعليًا بحالة AWAITING_PAYMENT،
  // وميوصلش إشعار للمطبخ إلا بعد ما الدفع يتأكد
  const payment = await startTenantPayment(input.tenantId, method, {
    amount: charge.amount,
    currency: charge.currency,
    redirectionUrl: `${input.redirectionUrlBase ?? ""}?orderId=${order.id}`,
    reference: order.id,
    customer: { name: input.customerName, phone: input.customerPhone },
  });

  if (!payment.ok) {
    // الدفع مابدأش = الطلب مش هيكمّل → استخدام الكود يرجع
    // (والطلب نفسه يتلغي زي الحجز - قبل كده كان بيفضل مستني دفع بالخصم بعد ما الكود رجع - تدقيق PAY-R-12)
    await prisma.catalogOrder.updateMany({ where: { id: order.id, paymentStatus: "AWAITING_PAYMENT" }, data: { status: "CANCELLED" } });
    if (promo) await promoCodes.release(input.tenantId, "menu", order.id);
    return { ...order, status: "CANCELLED" as const, paymentUrl: null, paymentError: payment.error, paymentInstructions: null };
  }

  const updated = await prisma.catalogOrder.update({
    where: { id: order.id },
    data: { myFatoorahInvoiceId: payment.invoiceId, myFatoorahPaymentUrl: payment.paymentUrl },
    include: { items: true },
  });

  if (method.type === "LINK") notifyAwaitingTransfer("menu", order.id);
  return { ...updated, paymentUrl: payment.paymentUrl, paymentError: null, paymentInstructions: null };
}

// بيتأكد من حالة دفع أوردر حقيقي بالسؤال المباشر لـ MyFatoorah (بمفتاح
// التاجر)، ولو نجح فعليًا بيبعت إشعار المطبخ - أول مرة بس
export async function confirmOrderPaymentIfPaid(orderId: string, paymentIdFromQuery?: string | null) {
  const order = await prisma.catalogOrder.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) throw new Error("Order not found");

  if (order.paymentStatus !== "AWAITING_PAYMENT") return order;

  // الدفعة لازم تخص فاتورة/دفعة الأوردر ده (SkipCash أو MyFatoorah)، ومتكونش اتستخدمت لأوردر تاني قبل كده
  const check = await verifyTenantGatewayPayment(order.tenantId, { paymentMethodType: order.paymentMethodType, invoiceId: order.myFatoorahInvoiceId }, paymentIdFromQuery);
  if (!check.paid || !check.paymentId) return order;
  const paymentId = check.paymentId;
  const reused = await prisma.catalogOrder.findFirst({ where: { myFatoorahPaymentId: paymentId, id: { not: order.id } } });
  if (reused) return order;

  // قفل: إشعار المطبخ مرة واحدة بس حتى لو الـ webhook ورجوع العميل وصلوا مع بعض
  const claimed = await zeroOnUniqueClash(prisma.catalogOrder.updateMany({ where: { id: order.id, paymentStatus: "AWAITING_PAYMENT" }, data: { paymentStatus: "PAID", myFatoorahPaymentId: paymentId } }));
  const updated = await prisma.catalogOrder.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
  if (claimed.count === 0) return updated;

  // دفع لطلب اتلغى (تدقيق PAY-R-06): الفلوس بتتسجّل والتاجر بيتبلّغ - والمطبخ مايجهّزش طلب ملغي
  if (updated.status === "CANCELLED") {
    await createNotification({
      tenantId: updated.tenantId,
      type: "CATALOG_ORDER",
      title: "Payment received for a cancelled order",
      body: `${updated.customerName} (${updated.customerPhone}) paid for ${updated.orderNumber ? `order #${updated.orderNumber}` : "an order"} that was already cancelled. Please contact them to make the order again or refund them.`,
      link: updated.isCatering ? "/catering" : "/catalog?tab=orders",
    });
    return updated;
  }

  // طلب قديم (أول تشغيل للـ job، أو البوابة كانت واقعة): الفلوس بتتسجّل والتاجر بس يتبلّغ - المطبخ والعميل مايوصلهمش
  // "طلب جديد" عن أكل من زمان (تدقيق N1). الكاترينج بميعاد المناسبة: لسه جاية = طلب عادي
  const tooLate = updated.isCatering && updated.eventAt ? updated.eventAt.getTime() <= Date.now() : updated.createdAt.getTime() < Date.now() - 24 * 3600_000;
  if (tooLate) {
    await createNotification({
      tenantId: updated.tenantId,
      type: "CATALOG_ORDER",
      title: "Late payment received",
      body: `${updated.customerName} (${updated.customerPhone}) paid for ${updated.orderNumber ? `order #${updated.orderNumber}` : "an order"} from ${updated.createdAt.toISOString().slice(0, 10)}. It's too late to prepare, so we didn't send it to the kitchen. Please contact them or refund them.`,
      link: updated.isCatering ? "/catering" : "/catalog?tab=orders",
    });
    return updated;
  }

  await notifyNewOrder(updated, updated.tenantId);
  return updated;
}

// التاجر بيأكد يدويًا إن العميل دفع (لو بيستخدم لينك دفع من مزوّد تاني)
export async function markOrderPaidManually(tenantId: string, orderId: string) {
  const order = await prisma.catalogOrder.findFirst({ where: { id: orderId, tenantId }, include: { items: true } });
  if (!order) throw new Error("Order not found");
  if (order.paymentStatus === "PAID") return order;
  if (order.paymentStatus !== "AWAITING_PAYMENT") throw new Error("This order isn't waiting for payment");
  const refuseCancelled = () => new AppError(409, "ORDER_CANCELLED", "This order was cancelled, so it can't be marked as paid. Please ask the customer to order again, or refund them.");
  if (order.status === "CANCELLED") throw refuseCancelled();
  // قفل (تدقيق PAY-R-10): ضغطتين مع بعض = الطلب يروح المطبخ مرة واحدة بس
  const claimed = await prisma.catalogOrder.updateMany({ where: { id: order.id, paymentStatus: "AWAITING_PAYMENT", status: { not: "CANCELLED" } }, data: { paymentStatus: "PAID" } });
  const updated = await prisma.catalogOrder.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
  if (claimed.count === 0) {
    if (updated.paymentStatus !== "PAID") throw refuseCancelled();
    return updated;
  }
  // أوردر الكاش راح للمطبخ خلاص وقت الطلب - مانبعتش إشعار تاني
  if (!confirmsOnOrder(order.paymentMethodType)) await notifyNewOrder(updated, updated.tenantId);
  return updated;
}

// طلبات المنيو والكاترينج المستنية دفع بالكارت (تدقيق PAY-R-04): المدفوع يتأكد ويروح المطبخ حتى لو العميل مارجعش
// للصفحة، والمش مدفوع بعد المهلة يتلغي وكود الخصم يرجع. التحويل واللينك والكاش مابيتلمسوش خالص.
// بيتنادى من jobs/order-payment-expiry.ts، وكل تغيير بشرط على الحالة فنسختين من السيرفر مايعملوش الحاجة مرتين
const ASK_AFTER_MIN = 3; // العميل لسه على صفحة الدفع - مالوش لازمة نسأل قبلها
export async function settleUnpaidMenuOrders(now = new Date(), holdMinutes = 60) {
  const expireBefore = new Date(now.getTime() - holdMinutes * 60_000);
  const askBefore = new Date(now.getTime() - Math.min(holdMinutes, ASK_AFTER_MIN) * 60_000);
  let expired = 0;
  let paid = 0;
  const silent = new Map<string, number>();
  const select = { id: true, tenantId: true, paymentMethodType: true, myFatoorahInvoiceId: true, createdAt: true } as const;
  await forEachPage(
    (afterId) =>
      prisma.catalogOrder.findMany({
        where: { id: { gt: afterId }, paymentStatus: "AWAITING_PAYMENT", status: { notIn: ["CANCELLED", "COMPLETED"] }, paymentMethodType: { in: AUTO_GATEWAYS }, createdAt: { lt: askBefore } },
        select,
        orderBy: { id: "asc" },
        take: 50,
      }),
    async (o) => {
      const answer = await askGateway(o, now, silent);
      if (answer === "paid") {
        const r = await confirmOrderPaymentIfPaid(o.id);
        if (r.paymentStatus === "PAID") paid++;
        return;
      }
      if (answer === "unknown" || o.createdAt >= expireBefore) return;
      const done = await prisma.catalogOrder.updateMany({ where: { id: o.id, paymentStatus: "AWAITING_PAYMENT", status: { notIn: ["CANCELLED", "COMPLETED"] } }, data: { status: "CANCELLED" } });
      expired += done.count;
      if (done.count) await promoCodes.release(o.tenantId, "menu", o.id);
    },
    "menu-payments"
  );
  await recheckCancelled(
    "menu-payments-cancelled",
    now,
    (since, afterId) =>
      prisma.catalogOrder.findMany({
        where: { id: { gt: afterId }, paymentStatus: "AWAITING_PAYMENT", status: "CANCELLED", paymentMethodType: { in: AUTO_GATEWAYS }, myFatoorahInvoiceId: { not: null }, createdAt: { gte: since } },
        select,
        orderBy: { id: "asc" },
        take: 50,
      }),
    (o) => confirmOrderPaymentIfPaid(o.id)
  );
  return { expired, paid };
}
