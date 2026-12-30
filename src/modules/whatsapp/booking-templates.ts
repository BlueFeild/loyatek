import { prisma } from "../../config/db";
import {
  createWhatsappTemplate,
  findWhatsappTemplateByName,
  getOrCreateWhatsappSettings,
  getWhatsappTemplateStatus,
  recordWhatsappMessage,
  sendWhatsappTemplate,
} from "./whatsapp.service";

// قوالب الحجز الجاهزة اللي بتتبعت لـ Meta تتعتمد (UTILITY). بعد الاعتماد
// الرسايل دي بتوصل لأي رقم - من غير شرط إن العميل كلّم البيزنس آخر 24 ساعة
export const BOOKING_TEMPLATE_PURPOSES = ["BOOKING_CONFIRMATION", "BOOKING_MERCHANT_ALERT", "BOOKING_REMINDER", "BOOKING_CANCELLED"] as const;
export type BookingTemplatePurpose = (typeof BOOKING_TEMPLATE_PURPOSES)[number];
export const ORDER_TEMPLATE_PURPOSES = ["ORDER_RECEIVED", "ORDER_READY"] as const;
export type OrderTemplatePurpose = (typeof ORDER_TEMPLATE_PURPOSES)[number];
export const LOYALTY_TEMPLATE_PURPOSES = ["LOYALTY_CARD", "LOYALTY_STAMP", "LOYALTY_REWARD"] as const;
export type LoyaltyTemplatePurpose = (typeof LOYALTY_TEMPLATE_PURPOSES)[number];
export const STORE_TEMPLATE_PURPOSES = ["STORE_ORDER_RECEIVED", "STORE_ORDER_SHIPPED", "STORE_ORDER_DELIVERED", "STORE_NEW_ORDER"] as const;
export type StoreTemplatePurpose = (typeof STORE_TEMPLATE_PURPOSES)[number];
export const PROPERTY_TEMPLATE_PURPOSES = ["PROPERTY_NEW_ENQUIRY", "PROPERTY_NEW_VIEWING", "PROPERTY_VIEWING_CONFIRMED"] as const;
export type PropertyTemplatePurpose = (typeof PROPERTY_TEMPLATE_PURPOSES)[number];
export const TICKET_TEMPLATE_PURPOSES = ["TICKET_CONFIRMED", "TICKET_REMINDER"] as const;
export type TicketTemplatePurpose = (typeof TICKET_TEMPLATE_PURPOSES)[number];
// رسالة بداية محادثة جديدة: الموظف بيكتب الاسم والموضوع ويبعتها من "محادثة جديدة" (2026-12-30)
export const CHAT_TEMPLATE_PURPOSES = ["CHAT_OPENING"] as const;
export type ChatTemplatePurpose = (typeof CHAT_TEMPLATE_PURPOSES)[number];
export type ManagedTemplatePurpose = ChatTemplatePurpose | BookingTemplatePurpose | OrderTemplatePurpose | LoyaltyTemplatePurpose | StoreTemplatePurpose | PropertyTemplatePurpose | TicketTemplatePurpose;
export type TemplateLang = "en" | "ar";

interface TemplateDef {
  name: string;
  // ترتيب المتغيرات {{1}} {{2}} ... (أسماء القيم اللي بنملاها وقت الإرسال)
  params: string[];
  body: Record<TemplateLang, string>;
  example: string[];
  // الافتراضي UTILITY. رسالة بداية المحادثة مش مرتبطة بطلب للعميل → تسويقية عند Meta
  category?: "UTILITY" | "MARKETING";
}

// Meta بترفض متغير في أول أو آخر النص - كل قالب بيبدأ وبيخلص بكلام.
// رسايل احترافية فيها كل التفاصيل (الخدمة، الميعاد، مع مين، رقم الحجز).
// الأسماء اتغيرت (نسخة 3 - نص العميل) عشان Meta مابتسمحش بتعديل قالب اتبعت قبل كده
export const BOOKING_TEMPLATES: Record<BookingTemplatePurpose, TemplateDef> = {
  BOOKING_CONFIRMATION: {
    name: "bf_booking_request_received",
    params: ["customer_name", "provider_name", "service_type", "date", "time", "provider_name", "provider_phone"],
    body: {
      en: `🔔 Booking Request Received!

Hi {{1}},
Thank you for booking with us! Your request has been sent to {{2}}.

📋 Booking Details:
• Service: {{3}}
• Date: {{4}}
• Time: {{5}}
• Provider: {{6}}

📞 Need assistance? Contact the provider directly at: {{7}}

We look forward to serving you! ✨`,
      ar: `🔔 تم استلام طلب الحجز!

أهلًا {{1}}،
شكرًا لحجزك معنا! تم إرسال طلبك إلى {{2}}.

📋 تفاصيل الحجز:
• الخدمة: {{3}}
• التاريخ: {{4}}
• الوقت: {{5}}
• مقدم الخدمة: {{6}}

📞 محتاج مساعدة؟ تواصل مع مقدم الخدمة مباشرة على: {{7}}

في انتظارك! ✨`,
    },
    example: ["Fatima", "Glow Salon", "Haircut & Styling", "17/10/2026", "16:00", "Glow Salon", "+97455512345"],
  },
  BOOKING_MERCHANT_ALERT: {
    name: "bf_new_booking_notification",
    params: ["provider_name", "customer_name", "phone", "service_type", "date", "time"],
    body: {
      en: `🔔 New Booking Notification

Hi {{1}},
You have received a new booking through the platform. Here are the details:

👤 Customer Name: {{2}}

📞 Contact Number: {{3}}

🛠️ Requested Service: {{4}}

📅 Date: {{5}}

⏰ Time: {{6}}

📌 Please review your dashboard to manage or confirm this request`,
      ar: `🔔 إشعار حجز جديد

أهلًا {{1}}،
وصلك حجز جديد من خلال المنصة. دي التفاصيل:

👤 اسم العميل: {{2}}

📞 رقم التواصل: {{3}}

🛠️ الخدمة المطلوبة: {{4}}

📅 التاريخ: {{5}}

⏰ الوقت: {{6}}

📌 راجع لوحة التحكم عشان تدير الطلب أو تأكده`,
    },
    example: ["Glow Salon", "Fatima", "+97455512345", "Haircut & Styling", "17/10/2026", "16:00"],
  },
  BOOKING_REMINDER: {
    name: "bf_appointment_reminder",
    params: ["name", "business", "services", "date", "time", "resource"],
    body: {
      en: `Reminder ⏰ Hi {{1}}, this is a friendly reminder of your appointment at {{2}}.

🔹 Service: {{3}}
📅 Date: {{4}}
⏰ Time: {{5}}
👤 With: {{6}}

Need to change it? Simply reply to this message. See you soon!`,
      ar: `تذكير ⏰ أهلًا {{1}}، بنفكّرك بموعدك في {{2}}.

🔹 الخدمة: {{3}}
📅 التاريخ: {{4}}
⏰ الوقت: {{5}}
👤 مع: {{6}}

لو حابب تغيّره، رد على هذه الرسالة. في انتظارك!`,
    },
    example: ["Fatima", "Glow Salon", "Haircut & Styling", "17/10/2026", "16:00", "Sara"],
  },
  // لما التاجر يلغي الحجز من لوحة التحكم (2026-12-19) - مع لينك صفحة الحجز عشان يحجز تاني
  BOOKING_CANCELLED: {
    name: "bf_booking_cancelled",
    params: ["customer_name", "business", "date", "time", "book_link"],
    body: {
      en: `Booking cancelled ❌

Hi {{1}},
We're sorry, your appointment at {{2}} on {{3}} at {{4}} has been cancelled.

To book a new time, please visit: {{5}}

We apologise for any inconvenience.`,
      ar: `تم إلغاء الحجز ❌

مرحبًا {{1}}،
نعتذر، فقد تم إلغاء موعدك في {{2}} يوم {{3}} الساعة {{4}}.

لحجز موعد جديد، يُرجى زيارة: {{5}}

نعتذر عن أي إزعاج.`,
    },
    example: ["Fatima", "Glow Salon", "17/10/2026", "16:00", "https://digital.blue-field.co/book/glow-salon"],
  },
};

// قوالب الأوردرات (المنيو): تأكيد استلام الطلب + "طلبك جاهز"
export const ORDER_TEMPLATES: Record<OrderTemplatePurpose, TemplateDef> = {
  ORDER_RECEIVED: {
    name: "bf_order_received",
    params: ["customer_name", "business", "items", "total", "mode"],
    body: {
      en: `🧾 Order Received!

Hi {{1}},
Thank you for your order from {{2}}.

📦 Items: {{3}}
💰 Total: {{4}}
📍 Order type: {{5}}

We are preparing it now. Thank you!`,
      ar: `🧾 تم استلام طلبك!

أهلًا {{1}}،
شكرًا لطلبك من {{2}}.

📦 الأصناف: {{3}}
💰 الإجمالي: {{4}}
📍 نوع الطلب: {{5}}

جاري تجهيز طلبك الآن. شكرًا لك!`,
    },
    example: ["Fatima", "Glow Cafe", "2× Latte, 1× Croissant", "QAR 45.00", "Pickup"],
  },
  ORDER_READY: {
    name: "bf_order_ready",
    params: ["customer_name", "business", "reference", "mode"],
    body: {
      en: `✅ Your order is ready!

Hi {{1}},
Your order from {{2}} is ready.

🧾 Order number: {{3}}
📍 Order type: {{4}}

Thank you for choosing us!`,
      ar: `✅ طلبك جاهز!

أهلًا {{1}}،
طلبك من {{2}} جاهز الآن.

🧾 رقم الطلب: {{3}}
📍 نوع الطلب: {{4}}

شكرًا لاختيارك لنا!`,
    },
    example: ["Fatima", "Glow Cafe", "A1B2C3", "Pickup"],
  },
};

// كارت الولاء (2026-12-01): لينك الكارت + ختم جديد + الهدية جاهزة
export const LOYALTY_TEMPLATES: Record<LoyaltyTemplatePurpose, TemplateDef> = {
  LOYALTY_CARD: {
    name: "bf_loyalty_card",
    params: ["customer_name", "business", "link"],
    body: {
      en: `⭐ Your loyalty card

Hi {{1}},
Here is your loyalty card at {{2}}:
{{3}}

Show the QR code on every visit to collect your stamps.`,
      ar: `⭐ كارت الولاء الخاص بك

أهلًا {{1}}،
هذا كارت الولاء الخاص بك في {{2}}:
{{3}}

اعرض كود QR في كل زيارة لتجمع أختامك.`,
    },
    example: ["Fatima", "Glow Cafe", "https://digital.blue-field.co/card/glow-cafe/abc"],
  },
  LOYALTY_STAMP: {
    name: "bf_loyalty_stamp",
    params: ["customer_name", "business", "progress", "link"],
    body: {
      en: `⭐ New stamp!

Hi {{1}},
Thank you for visiting {{2}}.

Your card: {{3}}
See your card: {{4}}

See you soon!`,
      ar: `⭐ ختم جديد!

أهلًا {{1}}،
شكرًا لزيارتك {{2}}.

كارتك: {{3}}
شوف كارتك: {{4}}

نشوفك قريب!`,
    },
    example: ["Fatima", "Glow Cafe", "5 of 9 stamps — 4 more for a free coffee", "https://digital.blue-field.co/card/glow-cafe/abc"],
  },
  LOYALTY_REWARD: {
    name: "bf_loyalty_reward",
    params: ["customer_name", "business", "reward", "link"],
    body: {
      en: `🎁 Your reward is ready!

Hi {{1}},
You collected all your stamps at {{2}}.

🎁 Your reward: {{3}}
Show your card on your next visit: {{4}}

Thank you for being a loyal customer!`,
      ar: `🎁 هديتك جاهزة!

أهلًا {{1}}،
جمعت كل أختامك في {{2}}.

🎁 هديتك: {{3}}
اعرض كارتك في زيارتك الجاية: {{4}}

شكرًا لأنك عميل وفي!`,
    },
    example: ["Fatima", "Glow Cafe", "A free coffee", "https://digital.blue-field.co/card/glow-cafe/abc"],
  },
};

// المتجر الأونلاين (2026-12-01): للعميل (وصل طلبك / اتشحن / اتسلّم) + تنبيه للتاجر بطلب جديد
export const STORE_TEMPLATES: Record<StoreTemplatePurpose, TemplateDef> = {
  STORE_ORDER_RECEIVED: {
    name: "bf_shop_order_received",
    params: ["customer_name", "business", "number", "total", "link"],
    body: {
      en: `🛍️ Order received!

Hi {{1}},
Thank you for shopping at {{2}}.

🧾 Order number: #{{3}}
💰 Total: {{4}}
Follow your order here: {{5}}

We will let you know when it is on its way.`,
      ar: `🛍️ وصلنا طلبك!

أهلًا {{1}}،
شكرًا لطلبك من {{2}}.

🧾 رقم الطلب: #{{3}}
💰 الإجمالي: {{4}}
تابع طلبك من هنا: {{5}}

هنبلغك أول ما يخرج للتوصيل.`,
    },
    example: ["Fatima", "Rosella Boutique", "12", "QAR 320.00", "https://digital.blue-field.co/shop/rosella/order/abc"],
  },
  STORE_ORDER_SHIPPED: {
    name: "bf_shop_order_shipped",
    params: ["customer_name", "business", "number", "link"],
    body: {
      en: `🚚 Your order is on its way!

Hi {{1}},
Your order #{{3}} from {{2}} has been shipped.

Track it here: {{4}}

Thank you for shopping with us!`,
      ar: `🚚 طلبك في الطريق!

أهلًا {{1}}،
طلبك رقم #{{3}} من {{2}} خرج للتوصيل.

تابعه من هنا: {{4}}

شكرًا لتسوقك معانا!`,
    },
    example: ["Fatima", "Rosella Boutique", "12", "https://digital.blue-field.co/shop/rosella/order/abc"],
  },
  STORE_ORDER_DELIVERED: {
    name: "bf_shop_order_delivered",
    params: ["customer_name", "business", "number"],
    body: {
      en: `✅ Order delivered

Hi {{1}},
Your order #{{3}} from {{2}} has been delivered.

We hope you love it. Thank you for shopping with us!`,
      ar: `✅ تم توصيل طلبك

أهلًا {{1}}،
طلبك رقم #{{3}} من {{2}} وصل.

نتمنى يعجبك. شكرًا لتسوقك معانا!`,
    },
    example: ["Fatima", "Rosella Boutique", "12"],
  },
  STORE_NEW_ORDER: {
    name: "bf_shop_new_order",
    params: ["business", "number", "customer_name", "phone", "total", "items"],
    body: {
      en: `🔔 New shop order

Hi {{1}},
You have a new order #{{2}}.

👤 Customer: {{3}}
📞 Phone: {{4}}
💰 Total: {{5}}
📦 Items: {{6}}

Open your dashboard to confirm and ship it.`,
      ar: `🔔 طلب جديد في المتجر

أهلًا {{1}}،
وصلك طلب جديد رقم #{{2}}.

👤 العميل: {{3}}
📞 الرقم: {{4}}
💰 الإجمالي: {{5}}
📦 الأصناف: {{6}}

افتح لوحة التحكم عشان تأكده وتشحنه.`,
    },
    example: ["Rosella Boutique", "12", "Fatima", "+97455551234", "QAR 320.00", "1× Rose perfume 50ml, 2× Silk scarf"],
  },
};

// كتالوج العقارات (2026-12-01): تنبيه الوكيل (استفسار / طلب معاينة) + تأكيد المعاينة للعميل
export const PROPERTY_TEMPLATES: Record<PropertyTemplatePurpose, TemplateDef> = {
  PROPERTY_NEW_ENQUIRY: {
    name: "bf_property_enquiry",
    params: ["business", "customer_name", "phone", "property", "message"],
    body: {
      en: `🏠 New property enquiry

Hi {{1}},
You have a new enquiry.

👤 Name: {{2}}
📞 Phone: {{3}}
🏠 Property: {{4}}
💬 Message: {{5}}

Reply to the customer soon from your dashboard.`,
      ar: `🏠 استفسار جديد عن عقار

أهلًا {{1}}،
وصلك استفسار جديد.

👤 الاسم: {{2}}
📞 الرقم: {{3}}
🏠 العقار: {{4}}
💬 الرسالة: {{5}}

رد على العميل بسرعة من لوحة التحكم.`,
    },
    example: ["Pearl Homes", "Ahmed", "+97455551234", "2-bedroom flat in The Pearl", "Is it still available?"],
  },
  PROPERTY_NEW_VIEWING: {
    name: "bf_property_viewing_request",
    params: ["business", "customer_name", "phone", "property", "date", "time"],
    body: {
      en: `📅 New viewing request

Hi {{1}},
A customer wants to see a property.

👤 Name: {{2}}
📞 Phone: {{3}}
🏠 Property: {{4}}
📅 Day: {{5}}
⏰ Time: {{6}}

Open your dashboard to confirm the viewing.`,
      ar: `📅 طلب معاينة جديد

أهلًا {{1}}،
عميل عايز يعاين عقار.

👤 الاسم: {{2}}
📞 الرقم: {{3}}
🏠 العقار: {{4}}
📅 اليوم: {{5}}
⏰ الوقت: {{6}}

افتح لوحة التحكم عشان تأكد المعاينة.`,
    },
    example: ["Pearl Homes", "Ahmed", "+97455551234", "2-bedroom flat in The Pearl", "Sunday 7 December", "10:30"],
  },
  PROPERTY_VIEWING_CONFIRMED: {
    name: "bf_property_viewing_confirmed",
    params: ["customer_name", "business", "property", "date", "time", "place"],
    body: {
      en: `✅ Your viewing is confirmed

Hi {{1}},
{{2}} confirmed your viewing.

🏠 Property: {{3}}
📅 Day: {{4}}
⏰ Time: {{5}}
📍 Place: {{6}}

See you there!`,
      ar: `✅ تم تأكيد المعاينة

أهلًا {{1}}،
{{2}} أكد ميعاد المعاينة.

🏠 العقار: {{3}}
📅 اليوم: {{4}}
⏰ الوقت: {{5}}
📍 المكان: {{6}}

في انتظارك!`,
    },
    example: ["Ahmed", "Pearl Homes", "2-bedroom flat in The Pearl", "Sunday 7 December", "10:30", "The Pearl, Doha"],
  },
};

// التذاكر والمقاعد (2026-12-03): التذكرة جاهزة + تذكير قبل العرض (لينك التذكرة في النص)
export const TICKET_TEMPLATES: Record<TicketTemplatePurpose, TemplateDef> = {
  TICKET_CONFIRMED: {
    name: "bf_ticket_confirmed",
    params: ["customer_name", "event", "date", "time", "seats", "link"],
    body: {
      en: `🎟️ Your tickets are confirmed

Hi {{1}},
Your booking for {{2}} is confirmed.

📅 {{3}} at {{4}}
💺 {{5}}

Your ticket (show the QR code at the door):
{{6}}

See you there!`,
      ar: `🎟️ تم تأكيد تذاكرك

أهلًا {{1}}،
تم تأكيد حجزك في {{2}}.

📅 {{3}} - {{4}}
💺 {{5}}

تذكرتك (اعرض كود QR على الباب):
{{6}}

نشوفك هناك!`,
    },
    example: ["Fatima", "Spring Concert", "2026-12-20", "19:30", "A-5, A-6", "https://digital.blue-field.co/ticket/0A1B2C3D4E5F60718293"],
  },
  TICKET_REMINDER: {
    name: "bf_ticket_reminder",
    params: ["customer_name", "event", "date", "time", "seats", "link"],
    body: {
      en: `⏰ Event reminder

Hi {{1}},
This is a reminder for {{2}}.

📅 {{3}} at {{4}}
💺 {{5}}

Your ticket:
{{6}}

See you soon!`,
      ar: `⏰ تذكير بالفعالية

أهلًا {{1}}،
تذكير بموعد {{2}}.

📅 {{3}} - {{4}}
💺 {{5}}

تذكرتك:
{{6}}

نشوفك قريب!`,
    },
    example: ["Fatima", "Spring Concert", "2026-12-20", "19:30", "A-5, A-6", "https://digital.blue-field.co/ticket/0A1B2C3D4E5F60718293"],
  },
};

export const CHAT_TEMPLATES: Record<ChatTemplatePurpose, TemplateDef> = {
  CHAT_OPENING: {
    name: "bf_chat_opening",
    params: ["customer_name", "business", "topic"],
    category: "MARKETING",
    body: {
      en: `Hello {{1}},

This is the team at {{2}}. We'd like to talk with you about {{3}}.

Is now a good time? Just reply to this message.`,
      ar: `مرحبًا {{1}}،

معك فريق {{2}}. نود التواصل معك بخصوص {{3}}.

هل الوقت مناسب للحديث؟ يمكنك الرد على هذه الرسالة مباشرة.`,
    },
    example: ["Fatima", "Blue Cafe", "your catering request"],
  },
};

const MANAGED_TEMPLATES: Record<ManagedTemplatePurpose, TemplateDef> = { ...BOOKING_TEMPLATES, ...ORDER_TEMPLATES, ...LOYALTY_TEMPLATES, ...STORE_TEMPLATES, ...PROPERTY_TEMPLATES, ...TICKET_TEMPLATES, ...CHAT_TEMPLATES };

export function templateName(purpose: ManagedTemplatePurpose, lang: TemplateLang) {
  return `${MANAGED_TEMPLATES[purpose].name}_${lang}`;
}

// القيم بالترتيب اللي القالب مستنيه
export function templateParams(purpose: ManagedTemplatePurpose, values: Record<string, string>): string[] {
  return MANAGED_TEMPLATES[purpose].params.map((p) => values[p] ?? "");
}

// النص النهائي (للسجل في Team Inbox) - نفس اللي العميل هيشوفه
export function renderTemplateBody(purpose: ManagedTemplatePurpose, lang: TemplateLang, params: string[]) {
  return MANAGED_TEMPLATES[purpose].body[lang].replace(/\{\{(\d+)\}\}/g, (_m, n: string) => params[Number(n) - 1] ?? "");
}

export function ensureBookingTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, BOOKING_TEMPLATE_PURPOSES);
}

export function ensureOrderTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, ORDER_TEMPLATE_PURPOSES);
}

export function ensurePropertyTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, PROPERTY_TEMPLATE_PURPOSES);
}

export function ensureStoreTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, STORE_TEMPLATE_PURPOSES);
}

export function ensureTicketTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, TICKET_TEMPLATE_PURPOSES);
}

export function ensureChatTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, CHAT_TEMPLATE_PURPOSES);
}

export function ensureLoyaltyTemplates(tenantId: string, lang: TemplateLang) {
  return ensureTemplates(tenantId, lang, LOYALTY_TEMPLATE_PURPOSES);
}

// بيبعت القوالب لـ Meta (اللي مش موجود منها بس) ويسجّلها PENDING
async function ensureTemplates(tenantId: string, lang: TemplateLang, purposes: readonly ManagedTemplatePurpose[]) {
  const settings = await getOrCreateWhatsappSettings(tenantId);
  if (!settings.isConnected || !settings.metaAccessToken || !settings.metaWabaId) {
    throw new Error("Connect WhatsApp (with your WABA ID) and press “Verify connection” first.");
  }
  const results: { purpose: ManagedTemplatePurpose; name: string; status: string; error?: string }[] = [];
  for (const purpose of purposes) {
    const name = templateName(purpose, lang);
    const existing = await prisma.whatsappTemplate.findFirst({ where: { tenantId, name } });
    if (existing && existing.status !== "REJECTED") {
      results.push({ purpose, name, status: existing.status });
      continue;
    }
    const def = MANAGED_TEMPLATES[purpose];
    let metaTemplateId: string | undefined;
    let status = "PENDING";
    const created = await createWhatsappTemplate(settings.metaAccessToken, settings.metaWabaId, {
      name,
      language: lang,
      category: def.category ?? "UTILITY",
      bodyText: def.body[lang],
      bodyExamples: def.example,
    });
    if (created.ok) {
      metaTemplateId = created.metaTemplateId;
    } else {
      // القالب ممكن يكون اتعمل قبل كده عند Meta - بنربطه بدل ما نفشل
      const found = await findWhatsappTemplateByName(settings.metaAccessToken, settings.metaWabaId, name, lang);
      if (!found) {
        results.push({ purpose, name, status: "ERROR", error: created.error });
        continue;
      }
      metaTemplateId = found.id;
      status = found.status === "APPROVED" ? "APPROVED" : found.status === "REJECTED" ? "REJECTED" : "PENDING";
    }
    const data = {
      tenantId,
      settingsId: settings.id,
      name,
      language: lang,
      category: def.category ?? "UTILITY",
      bodyText: def.body[lang],
      metaTemplateId,
      status: status as "PENDING" | "APPROVED" | "REJECTED",
      rejectionReason: null,
      purpose,
    };
    if (existing) await prisma.whatsappTemplate.update({ where: { id: existing.id }, data });
    else await prisma.whatsappTemplate.create({ data });
    results.push({ purpose, name, status });
  }
  return results;
}

// القالب المعتمد لغرض معيّن. لو لسه PENDING بنسأل Meta عن حالته (مرة كل ما
// نحتاجه) - عشان أول ما يتعتمد يبدأ يتبعت من غير ما حد يدوس حاجة
export async function getApprovedBookingTemplate(tenantId: string, purpose: ManagedTemplatePurpose, lang: TemplateLang) {
  const tpl = await prisma.whatsappTemplate.findFirst({ where: { tenantId, name: templateName(purpose, lang) } });
  if (!tpl) return null;
  if (tpl.status === "APPROVED") return tpl;
  if (tpl.status === "PENDING" && tpl.metaTemplateId) {
    const settings = await getOrCreateWhatsappSettings(tenantId);
    if (!settings.metaAccessToken) return null;
    const check = await getWhatsappTemplateStatus(settings.metaAccessToken, tpl.metaTemplateId);
    if (check.ok && (check.status === "APPROVED" || check.status === "REJECTED")) {
      const updated = await prisma.whatsappTemplate.update({
        where: { id: tpl.id },
        data: { status: check.status, rejectionReason: check.rejectionReason ?? null },
      });
      return updated.status === "APPROVED" ? updated : null;
    }
  }
  return null;
}

// إرسال رسالة حجز بالقالب المعتمد (لو موجود) وتسجيلها في Team Inbox.
// بيرجّع null لو مفيش قالب معتمد - اللي استدعاها يقرر يبعت نص حر بداله
export async function sendBookingTemplate(
  tenantId: string,
  purpose: ManagedTemplatePurpose,
  lang: TemplateLang,
  to: string,
  values: Record<string, string>,
  contactName?: string
): Promise<{ ok: boolean; error?: string } | null> {
  const tpl = await getApprovedBookingTemplate(tenantId, purpose, lang);
  if (!tpl) return null;
  const settings = await getOrCreateWhatsappSettings(tenantId);
  if (!settings.metaAccessToken || !settings.metaPhoneNumberId) return null;
  const params = templateParams(purpose, values);
  const phone = to.replace(/[^\d]/g, "");
  const result = await sendWhatsappTemplate(settings.metaAccessToken, settings.metaPhoneNumberId, phone, tpl.name, tpl.language, params);
  await recordWhatsappMessage({
    tenantId,
    direction: "OUT",
    contactPhone: phone,
    contactName,
    body: renderTemplateBody(purpose, lang, params),
    kind: "template",
    waMessageId: result.messageId,
    status: result.ok ? "sent" : "failed",
    error: result.ok ? null : result.error,
  });
  return result;
}
