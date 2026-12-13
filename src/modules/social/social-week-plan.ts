import type { PlanDay } from "../ai/ideas-calendar";
import { zonedDateHourToUtc } from "../../utils/timezone";

// "خطط أسبوعي" (منطق بحت، من غير داتابيز): خطة مجانية من غير ذكاء اصطناعي + مواعيد البوستات

export interface PlanIdea {
  date: string; // YYYY-MM-DD
  type: string;
  occasion: string;
  title: string;
  caption: string;
}

type Lang = "en" | "ar";

// أنواع بالترتيب (مايتكررش نفس النوع يومين ورا بعض)
const ROTATION = ["offer", "behind_scenes", "tip", "product", "offer", "behind_scenes", "product"] as const;

const TEXTS: Record<Lang, Record<string, { title: string; caption: string }>> = {
  en: {
    offer: { title: "Your offer of the week", caption: "Tell people about your offer this week and how to book or order. Add a clear photo of it." },
    behind_scenes: { title: "Behind the scenes", caption: "Show your team preparing or working today — people love seeing the real place." },
    tip: { title: "A helpful tip", caption: "Share one simple tip your customers will find useful, related to what you sell." },
    product: { title: "Customer favourite", caption: "Show your most loved product or service with a nice photo and one line about why people love it." },
    occasion: { title: "Happy {occasion}", caption: "Wish your followers a happy {occasion} and mention anything special you have for it." },
  },
  ar: {
    offer: { title: "عرض الأسبوع", caption: "أخبر الناس بعرضك لهذا الأسبوع وكيف يحجزون أو يطلبون. أضف صورة واضحة له." },
    behind_scenes: { title: "من خلف الكواليس", caption: "صوّر فريقك أثناء التجهيز أو العمل اليوم، فالناس يحبون رؤية المكان الحقيقي." },
    tip: { title: "نصيحة مفيدة", caption: "شارك نصيحة بسيطة واحدة تفيد عملاءك وتتعلق بما تبيعه." },
    product: { title: "المفضّل عند العملاء", caption: "اعرض المنتج أو الخدمة الأكثر حبًا لدى الناس بصورة جميلة وسطر واحد يوضح سبب حبهم لها." },
    occasion: { title: "{occasion} سعيد", caption: "هنّئ متابعيك بـ {occasion} وأخبرهم إن كان لديك عرض مميز بهذه المناسبة." },
  },
};

// خطة مجانية: فكرة لكل يوم من تقويم المناسبات (يوم فيه مناسبة = بوست تهنئة)
export function templatePlan(days: PlanDay[], lang: Lang): PlanIdea[] {
  return days.map((d, i) => {
    const occasion = d.occasions[0] ?? "";
    const type = occasion ? "occasion" : ROTATION[i % ROTATION.length];
    const t = TEXTS[lang][type];
    const fill = (s: string) => s.replace(/\{occasion\}/g, occasion);
    return { date: d.date, type, occasion, title: fill(t.title), caption: fill(t.caption) };
  });
}

// النص اللي بيتحط في البوست نفسه (العنوان + الوصف)؛ التاجر بيعدّله قبل الموافقة
export function draftCaption(idea: { title: string; caption: string }): string {
  return `${idea.title}\n\n${idea.caption}`.slice(0, 2000);
}

// ميعاد كل بوست: نفس الساعة في كل يوم بتوقيت الشركة. لو ميعاد النهارده عدّى (أو قرّب) ← بعد ساعة من دلوقتي
export function planSlots(dates: string[], time: { hour: number; minute: number }, timeZone: string, now: Date): Date[] {
  const soonest = now.getTime() + 30 * 60_000;
  return dates.map((date) => {
    const at = new Date(zonedDateHourToUtc(date, time.hour, timeZone).getTime() + time.minute * 60_000);
    if (at.getTime() >= soonest) return at;
    const next = new Date(now.getTime() + 60 * 60_000);
    next.setUTCMinutes(0, 0, 0);
    return next;
  });
}

// الأسبوع اللي بنخطط له = من النهارده (بتوقيت الشركة)؛ المفتاح هو أول يوم
export const planWeekKey = (days: PlanDay[]) => days[0]?.date ?? "";
