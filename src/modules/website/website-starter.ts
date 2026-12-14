import { z } from "zod";
import { WEBSITE_TEMPLATES, type WebsiteContent } from "./website.schemas";

// "ابني موقعي": محتوى كامل جاهز لكل نوع نشاط (EN/AR) من غير AI.
// منطق خالص بيتختبر لوحده. الأسعار عمرها ما بتتألف: يا من خدمات الشركة الحقيقية يا من غير سعر.
// لازم تفضل نفس القائمة اللي في الفرونت (frontend/src/pages/website/websiteStarter.ts)

export const BUSINESS_TYPES = ["clinic", "beauty", "restaurant", "cafe", "shop", "realestate", "fitness", "education", "cars", "creative", "events", "business"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];
type Lang = "en" | "ar";

// أحسن 3 أشكال لكل نوع (الأول = المختار تلقائيًا)
export const SUGGESTED_TEMPLATES: Record<BusinessType, (typeof WEBSITE_TEMPLATES)[number][]> = {
  clinic: ["lx_clinic", "lumen", "pulse"],
  beauty: ["lx_salon", "atelier", "lumiere"],
  restaurant: ["lx_dine", "saffron", "bean"],
  cafe: ["bean", "bloom", "saffron"],
  shop: ["grid", "lumiere", "bloom"],
  realestate: ["lx_estate", "estate", "counsel"],
  fitness: ["forge", "noir", "pulse"],
  education: ["scholar", "bloom", "pulse"],
  cars: ["drive", "forge", "nova"],
  creative: ["frame", "noir", "grid"],
  events: ["gala", "lx_hotel", "noir"],
  business: ["lx_corporate", "counsel", "nova"],
};

interface Starter {
  title: string; // {name} = اسم النشاط
  subtitle: string;
  about: string; // {name} {city}
  servicesHeading: string;
  services: [string, string][]; // [اسم، وصف]
  faq: [string, string][];
  cta: [string, string];
}

type Dict = Record<BusinessType, Starter>;

const EN: Dict = {
  clinic: {
    title: "Caring for your health at {name}",
    subtitle: "Experienced doctors, modern care and easy appointments.",
    about: "{name} is a clinic{city} that puts patients first. Our team takes the time to listen, explain and treat you with care in a clean and calm place.",
    servicesHeading: "Our services",
    services: [["General check-up", "A full check with clear advice on next steps."], ["Specialist consultation", "See the right specialist for your case."], ["Follow-up visits", "We stay with you until you feel better."]],
    faq: [["How do I book an appointment?", "Send us a WhatsApp message or call us and we will find a time that suits you."], ["Do I need to bring anything?", "Please bring your ID and any old reports or medicines you take."]],
    cta: ["Book your visit today", "Message us on WhatsApp and we will reply quickly."],
  },
  beauty: {
    title: "Feel beautiful at {name}",
    subtitle: "Hair, skin and nails by people who love what they do.",
    about: "{name} is a beauty place{city} where you can relax and leave feeling your best. We use quality products and take care of every detail.",
    servicesHeading: "Our services",
    services: [["Hair styling", "Cuts, colour and styling for every occasion."], ["Skin care", "Facials and treatments for fresh, healthy skin."], ["Nails", "Manicure and pedicure with a clean, careful touch."]],
    faq: [["Do I need an appointment?", "We recommend booking so we can give you our full attention. WhatsApp us anytime."], ["Which products do you use?", "We use trusted, quality brands. Ask us about anything you are sensitive to."]],
    cta: ["Treat yourself", "Book your next visit with one message."],
  },
  restaurant: {
    title: "Good food at {name}",
    subtitle: "Fresh dishes made with care, every day.",
    about: "{name} is a restaurant{city} serving fresh food in a warm place. Come with family and friends, or order and enjoy it at home.",
    servicesHeading: "Our menu",
    services: [["Starters", "Light bites to begin your meal."], ["Main dishes", "Our most loved plates, cooked fresh."], ["Desserts", "Something sweet to finish."]],
    faq: [["Do you take reservations?", "Yes — message us on WhatsApp with the day, time and number of people."], ["Do you deliver?", "Ask us on WhatsApp about delivery to your area."]],
    cta: ["Hungry?", "Order now or book your table with one message."],
  },
  cafe: {
    title: "Your daily cup at {name}",
    subtitle: "Great coffee, fresh bakes and a cosy place to sit.",
    about: "{name} is a café{city} made for slow mornings and good conversations. Every cup is prepared with care.",
    servicesHeading: "What we serve",
    services: [["Coffee", "Hot and iced drinks made the way you like."], ["Fresh bakes", "Pastries and cakes baked every day."], ["Breakfast", "Simple, tasty plates to start your day."]],
    faq: [["Can I order ahead?", "Yes — send us your order on WhatsApp and pick it up ready."], ["Do you have seating?", "Yes, come and relax with us."]],
    cta: ["Come say hi", "Order ahead on WhatsApp and skip the wait."],
  },
  shop: {
    title: "Discover {name}",
    subtitle: "Quality products picked with care.",
    about: "{name} is a shop{city} offering products we truly believe in. We are happy to help you choose the right one.",
    servicesHeading: "Our products",
    services: [["New arrivals", "The latest pieces in our shop."], ["Best sellers", "What our customers love most."], ["Gifts", "Ideas for every person and occasion."]],
    faq: [["How can I order?", "Message us on WhatsApp with what you like and we will arrange it."], ["Do you deliver?", "Yes — ask us about delivery to your area."]],
    cta: ["Found something you like?", "Message us and we will help you order."],
  },
  realestate: {
    title: "Find your next home with {name}",
    subtitle: "Properties for sale and rent, with honest advice.",
    about: "{name} helps people{city} buy, sell and rent property with confidence. We know the market and we take the time to understand what you need.",
    servicesHeading: "How we help",
    services: [["Buy a property", "We find homes that match your budget and needs."], ["Rent a property", "Apartments and villas ready to move in."], ["Sell or rent out", "We market your property and find the right people."]],
    faq: [["Can I book a viewing?", "Yes — message us on WhatsApp with the property you like."], ["Do you help with paperwork?", "We guide you through every step until the keys are in your hand."]],
    cta: ["Looking for a property?", "Tell us what you need and we will send options."],
  },
  fitness: {
    title: "Get stronger at {name}",
    subtitle: "Training, coaching and a team that keeps you going.",
    about: "{name} is a fitness place{city} for every level. Our coaches help you set goals and reach them safely.",
    servicesHeading: "Our programs",
    services: [["Personal training", "One-to-one sessions built around you."], ["Group classes", "Fun, energetic classes with a coach."], ["Membership", "Train at your own pace any day we are open."]],
    faq: [["I am a beginner — is that OK?", "Of course. Our coaches start where you are."], ["Can I try a session?", "Message us on WhatsApp to ask about a trial."]],
    cta: ["Start today", "Message us and book your first session."],
  },
  education: {
    title: "Learn and grow with {name}",
    subtitle: "Friendly teachers and clear lessons.",
    about: "{name} is a learning centre{city} where students build skills and confidence step by step.",
    servicesHeading: "Our courses",
    services: [["Private lessons", "One-to-one teaching at the right pace."], ["Group courses", "Learn together in small groups."], ["Exam preparation", "Focused practice before exams."]],
    faq: [["How do I register?", "Send us a WhatsApp message and we will help you choose the right course."], ["Do you offer online lessons?", "Ask us — we will tell you what is available."]],
    cta: ["Ready to start?", "Message us to book a place."],
  },
  cars: {
    title: "Your car in good hands at {name}",
    subtitle: "Honest service, quality parts and quick work.",
    about: "{name} takes care of cars{city} with skilled technicians and clear prices before any work starts.",
    servicesHeading: "Our services",
    services: [["Maintenance", "Regular service to keep your car running well."], ["Repairs", "We find the problem and fix it properly."], ["Car care", "Cleaning and detailing inside and out."]],
    faq: [["Do I need to book?", "Booking saves you waiting — message us on WhatsApp."], ["Will I know the cost first?", "Yes, we explain the work and the cost before we start."]],
    cta: ["Car needs attention?", "Message us and book a time."],
  },
  creative: {
    title: "{name}",
    subtitle: "Photos, design and ideas that make you stand out.",
    about: "{name} is a creative studio{city}. We work closely with every client to tell their story beautifully.",
    servicesHeading: "What we do",
    services: [["Photography", "Portraits, products and events."], ["Design", "Logos, posts and everything your brand needs."], ["Video", "Short videos for social media and ads."]],
    faq: [["How do we start?", "Message us with your idea and we will suggest a plan."], ["How long does it take?", "It depends on the project — we agree on dates before we start."]],
    cta: ["Have a project in mind?", "Tell us about it on WhatsApp."],
  },
  events: {
    title: "Unforgettable moments with {name}",
    subtitle: "Events planned with care, from the first idea to the last guest.",
    about: "{name} plans and runs events{city}. Weddings, parties and company events — we handle the details so you can enjoy the day.",
    servicesHeading: "Our services",
    services: [["Weddings", "Beautiful setups and smooth planning."], ["Private parties", "Birthdays and family celebrations."], ["Company events", "Launches, gatherings and conferences."]],
    faq: [["How early should I book?", "The earlier the better — message us with your date."], ["Can you work with my budget?", "Yes, tell us your budget and we will suggest options."]],
    cta: ["Planning an event?", "Message us with your date and idea."],
  },
  business: {
    title: "{name}",
    subtitle: "Professional services you can trust.",
    about: "{name} is a company{city} that helps clients with clear advice and reliable work.",
    servicesHeading: "Our services",
    services: [["Consultation", "We understand your needs and suggest the best way forward."], ["Projects", "We plan and deliver the work on time."], ["Ongoing support", "We stay with you after the work is done."]],
    faq: [["How do we start working together?", "Send us a message and we will set up a short call."], ["Which areas do you serve?", "Ask us — we are happy to help."]],
    cta: ["Let's talk", "Message us and we will get back to you quickly."],
  },
};

const AR: Dict = {
  clinic: {
    title: "صحتك في أمان مع {name}",
    subtitle: "أطباء ذوو خبرة، ورعاية حديثة، ومواعيد سهلة.",
    about: "{name} عيادة{city} تضع المريض أولًا. يستمع إليك فريقنا ويشرح لك ويعالجك باهتمام في مكان نظيف وهادئ.",
    servicesHeading: "خدماتنا",
    services: [["كشف عام", "كشف كامل ونصيحة واضحة للخطوة التالية."], ["استشارة متخصص", "قابل المتخصص المناسب لحالتك."], ["متابعة", "نبقى معك حتى تتحسن."]],
    faq: [["كيف أحجز موعدًا؟", "أرسل لنا رسالة عبر واتساب أو اتصل بنا وسنجد وقتًا يناسبك."], ["ماذا أحضر معي؟", "أحضر بطاقتك وأي تقارير أو أدوية تتناولها."]],
    cta: ["احجز زيارتك اليوم", "راسلنا عبر واتساب وسنردّ بسرعة."],
  },
  beauty: {
    title: "إطلالة أجمل مع {name}",
    subtitle: "شعر وبشرة وأظافر بأيدي أشخاص يحبون عملهم.",
    about: "{name} مكان للجمال{city} تستمتع فيه بالراحة وتخرج بأجمل إطلالة. نستخدم منتجات عالية الجودة ونهتم بكل تفصيلة.",
    servicesHeading: "خدماتنا",
    services: [["تصفيف الشعر", "قص وصبغ وتسريحات لكل مناسبة."], ["العناية بالبشرة", "تنظيف وعلاجات لبشرة صحية ونضرة."], ["الأظافر", "مانيكير وباديكير بعناية ونظافة."]],
    faq: [["هل يجب الحجز مسبقًا؟", "ننصح بالحجز لنخصص لك الوقت كاملًا. راسلنا عبر واتساب في أي وقت."], ["ما المنتجات التي تستخدمونها؟", "ماركات موثوقة وعالية الجودة. أخبرنا إن كانت لديك حساسية من أي شيء."]],
    cta: ["دلّل نفسك", "احجز زيارتك القادمة برسالة واحدة."],
  },
  restaurant: {
    title: "طعام لذيذ في {name}",
    subtitle: "أطباق طازجة تُعدّ باهتمام كل يوم.",
    about: "{name} مطعم{city} يقدّم طعامًا طازجًا في مكان دافئ. تعال مع العائلة والأصدقاء، أو اطلب واستمتع به في المنزل.",
    servicesHeading: "القائمة",
    services: [["المقبلات", "أصناف خفيفة تبدأ بها وجبتك."], ["الأطباق الرئيسية", "أكثر أطباقنا التي يحبها الناس."], ["الحلويات", "شيء لذيذ تختم به."]],
    faq: [["هل تقبلون الحجوزات؟", "نعم، أرسل لنا عبر واتساب اليوم والساعة وعدد الأشخاص."], ["هل يوجد توصيل؟", "اسألنا عبر واتساب عن التوصيل إلى منطقتك."]],
    cta: ["هل أنت جائع؟", "اطلب الآن أو احجز طاولتك برسالة واحدة."],
  },
  cafe: {
    title: "فنجانك اليومي في {name}",
    subtitle: "قهوة مميزة ومخبوزات طازجة ومكان مريح.",
    about: "{name} مقهى{city} مناسب للصباحات الهادئة والجلسات اللطيفة. كل فنجان يُعدّ باهتمام.",
    servicesHeading: "ماذا نقدّم",
    services: [["القهوة", "مشروبات ساخنة وباردة كما تحب."], ["مخبوزات طازجة", "معجنات وكعك تُخبز كل يوم."], ["الفطور", "أطباق بسيطة ولذيذة تبدأ بها يومك."]],
    faq: [["هل يمكنني الطلب قبل وصولي؟", "نعم، أرسل طلبك عبر واتساب واستلمه جاهزًا."], ["هل توجد أماكن للجلوس؟", "نعم، تفضّل بالجلوس معنا."]],
    cta: ["تفضّل بزيارتنا", "اطلب مسبقًا عبر واتساب ووفّر وقت الانتظار."],
  },
  shop: {
    title: "اكتشف {name}",
    subtitle: "منتجات عالية الجودة مختارة بعناية.",
    about: "{name} متجر{city} يقدّم منتجات نثق بها. يسعدنا مساعدتك في اختيار الأنسب لك.",
    servicesHeading: "منتجاتنا",
    services: [["وصل حديثًا", "أحدث القطع لدينا."], ["الأكثر مبيعًا", "ما يحبه عملاؤنا أكثر."], ["هدايا", "أفكار لكل شخص ولكل مناسبة."]],
    faq: [["كيف أطلب؟", "أرسل لنا عبر واتساب ما أعجبك وسنرتّب كل شيء."], ["هل يوجد توصيل؟", "نعم، اسألنا عن التوصيل إلى منطقتك."]],
    cta: ["هل وجدت ما أعجبك؟", "راسلنا وسنساعدك في الطلب."],
  },
  realestate: {
    title: "اعثر على منزلك القادم مع {name}",
    subtitle: "عقارات للبيع والإيجار ونصيحة صادقة.",
    about: "{name} يساعد الناس{city} على الشراء والبيع والتأجير بثقة. نعرف السوق جيدًا ونأخذ وقتنا لنفهم ما تحتاجه.",
    servicesHeading: "كيف نساعدك",
    services: [["شراء عقار", "نجد لك منازل تناسب ميزانيتك واحتياجك."], ["استئجار عقار", "شقق وفلل جاهزة للسكن."], ["بيع عقارك أو تأجيره", "نسوّق عقارك ونصل إلى الأشخاص المناسبين."]],
    faq: [["هل يمكنني حجز معاينة؟", "نعم، أرسل لنا عبر واتساب العقار الذي أعجبك."], ["هل تساعدون في الأوراق؟", "نرافقك في كل خطوة حتى تتسلّم المفاتيح."]],
    cta: ["هل تبحث عن عقار؟", "أخبرنا بما تحتاجه وسنرسل لك خيارات."],
  },
  fitness: {
    title: "كن أقوى مع {name}",
    subtitle: "تمارين وتدريب وفريق يشجعك.",
    about: "{name} مكان للياقة{city} لكل المستويات. يساعدك مدربونا على تحديد هدفك وتحقيقه بأمان.",
    servicesHeading: "برامجنا",
    services: [["تدريب شخصي", "حصص فردية مصمّمة لك."], ["حصص جماعية", "حصص مليئة بالطاقة والمتعة مع مدرب."], ["اشتراك", "تمرّن بحرية في أي يوم نكون فيه مفتوحين."]],
    faq: [["أنا مبتدئ، هل يناسبني؟", "بالتأكيد. يبدأ مدربونا معك من مستواك."], ["هل يمكنني تجربة حصة؟", "راسلنا عبر واتساب واسأل عن حصة تجريبية."]],
    cta: ["ابدأ اليوم", "راسلنا واحجز أول حصة."],
  },
  education: {
    title: "تعلّم وتطوّر مع {name}",
    subtitle: "معلمون ودودون ودروس واضحة.",
    about: "{name} مركز تعليمي{city} يبني فيه الطلاب مهاراتهم وثقتهم خطوة بخطوة.",
    servicesHeading: "دوراتنا",
    services: [["دروس خصوصية", "تعليم فردي بالسرعة المناسبة."], ["دورات جماعية", "تعلّموا معًا في مجموعات صغيرة."], ["التحضير للامتحانات", "تدريب مركّز قبل الامتحانات."]],
    faq: [["كيف أسجّل؟", "أرسل لنا رسالة عبر واتساب وسنساعدك في اختيار الدورة المناسبة."], ["هل توجد دروس عبر الإنترنت؟", "اسألنا وسنخبرك بالمتاح."]],
    cta: ["هل أنت مستعد للبدء؟", "راسلنا واحجز مكانك."],
  },
  cars: {
    title: "سيارتك في أيدٍ أمينة مع {name}",
    subtitle: "خدمة صادقة وقطع غيار عالية الجودة وعمل سريع.",
    about: "{name} يعتني بالسيارات{city} بفنيين مهرة وأسعار واضحة قبل أي عمل.",
    servicesHeading: "خدماتنا",
    services: [["صيانة دورية", "لتبقى سيارتك بحالة جيدة."], ["إصلاح", "نكتشف المشكلة ونصلحها بشكل صحيح."], ["العناية بالسيارة", "تنظيف وتلميع من الداخل والخارج."]],
    faq: [["هل يجب الحجز؟", "الحجز يوفّر عليك الانتظار، راسلنا عبر واتساب."], ["هل أعرف التكلفة أولًا؟", "نعم، نشرح لك العمل والتكلفة قبل أن نبدأ."]],
    cta: ["هل تحتاج سيارتك إلى فحص؟", "راسلنا واحجز موعدًا."],
  },
  creative: {
    title: "{name}",
    subtitle: "تصوير وتصميم وأفكار تميّزك.",
    about: "{name} استوديو إبداعي{city}. نعمل بقرب من كل عميل لنروي قصته بشكل جميل.",
    servicesHeading: "ماذا نقدّم",
    services: [["تصوير", "بورتريه ومنتجات ومناسبات."], ["تصميم", "شعارات ومنشورات وكل ما تحتاجه علامتك."], ["فيديو", "فيديوهات قصيرة لوسائل التواصل والإعلانات."]],
    faq: [["كيف نبدأ؟", "أرسل لنا فكرتك وسنقترح خطة."], ["كم يستغرق العمل؟", "بحسب المشروع، ونتفق على المواعيد قبل أن نبدأ."]],
    cta: ["هل لديك مشروع؟", "حدّثنا عنه عبر واتساب."],
  },
  events: {
    title: "لحظات لا تُنسى مع {name}",
    subtitle: "مناسبات مخطط لها باهتمام من أول فكرة إلى آخر ضيف.",
    about: "{name} يخطط وينظّم المناسبات{city}. أفراح وحفلات ومناسبات شركات، نهتم بالتفاصيل وتستمتع أنت باليوم.",
    servicesHeading: "خدماتنا",
    services: [["أفراح", "تجهيزات جميلة وتنظيم مريح."], ["حفلات خاصة", "أعياد ميلاد واحتفالات عائلية."], ["مناسبات الشركات", "إطلاقات وتجمعات ومؤتمرات."]],
    faq: [["قبل كم من الوقت أحجز؟", "كلما كان أبكر كان أفضل، أرسل لنا التاريخ."], ["هل يناسب ميزانيتي؟", "نعم، أخبرنا بميزانيتك وسنقترح خيارات."]],
    cta: ["هل تخطط لمناسبة؟", "أرسل لنا التاريخ والفكرة."],
  },
  business: {
    title: "{name}",
    subtitle: "خدمات احترافية يمكنك الوثوق بها.",
    about: "{name} شركة{city} تساعد عملاءها بنصيحة واضحة وعمل يُعتمد عليه.",
    servicesHeading: "خدماتنا",
    services: [["استشارة", "نفهم احتياجك ونقترح أفضل طريق."], ["مشاريع", "نخطط وننفّذ العمل في موعده."], ["دعم مستمر", "نبقى معك بعد انتهاء العمل."]],
    faq: [["كيف نبدأ العمل معًا؟", "أرسل لنا رسالة وسنرتّب مكالمة قصيرة."], ["في أي مناطق تعملون؟", "اسألنا، يسعدنا مساعدتك."]],
    cta: ["لنتحدث", "راسلنا وسنردّ عليك بسرعة."],
  },
};

const LABELS = {
  en: { about: "About us", gallery: "Our work", faq: "Questions", hours: "Opening hours", contact: "Contact us", in: " in ", whatsapp: "WhatsApp us", call: "Call us", book: "Book now", menu: "See the menu", shop: "Shop now" },
  ar: { about: "من نحن", gallery: "من أعمالنا", faq: "أسئلة شائعة", hours: "مواعيد العمل", contact: "تواصل معنا", in: " في ", whatsapp: "راسلنا عبر واتساب", call: "اتصل بنا", book: "احجز الآن", menu: "عرض القائمة", shop: "تسوّق الآن" },
} as const;

// مدخلات الويزارد
export const generateSchema = z
  .object({
    businessType: z.enum(BUSINESS_TYPES),
    language: z.enum(["en", "ar"]),
    brandName: z.string().trim().min(1, "Please write your business name").max(80),
    tagline: z.string().trim().max(300).default(""),
    phone: z.string().max(30).default(""),
    whatsapp: z.string().max(30).default(""),
    city: z.string().trim().max(80).default(""),
    photoIds: z.array(z.string().uuid()).max(6, "Up to 6 photos").default([]),
    template: z.enum(WEBSITE_TEMPLATES).optional(),
    useAi: z.boolean().default(false),
  })
  .strict();
export type GenerateInput = z.infer<typeof generateSchema>;

// بيانات حقيقية من خدمات الشركة التانية
export interface RealService {
  title: string;
  text: string;
  price: number | null; // USD
}
export interface RealData {
  services: RealService[];
  servicesFrom: "booking" | "menu" | "store" | null;
  hours: string[] | null; // 7 أيام من الأحد؛ "" = مقفول
}

const fill = (s: string, name: string, city: string, lang: Lang) =>
  s.replace(/\{name\}/g, name).replace(/\{city\}/g, city ? `${LABELS[lang].in}${city}` : "");

// ساعة -> "9:00"
const hh = (h: number, m = 0) => `${h}:${String(m).padStart(2, "0")}`;

// مواعيد الحجز (openHour/closeHour + weeklyHours) -> نص لكل يوم
export function hoursFromBooking(openHour: number, closeHour: number, weekly: unknown): string[] {
  const w = weekly && typeof weekly === "object" ? (weekly as Record<string, unknown>) : null;
  return [0, 1, 2, 3, 4, 5, 6].map((d) => {
    const key = String(d);
    if (w && key in w) {
      const v = w[key] as { open?: unknown; close?: unknown } | null;
      if (!v) return "";
      if (typeof v.open === "number" && typeof v.close === "number") return `${hh(v.open)} – ${hh(v.close)}`;
    }
    return `${hh(openHour)} – ${hh(closeHour)}`;
  });
}

// مواعيد المنيو {"0": {open:"08:00", close:"22:00"} | null}؛ يوم ناقص = مفتوح طول اليوم
export function hoursFromMenu(opening: unknown, lang: Lang): string[] | null {
  if (!opening || typeof opening !== "object") return null;
  const o = opening as Record<string, unknown>;
  return [0, 1, 2, 3, 4, 5, 6].map((d) => {
    const key = String(d);
    if (!(key in o)) return lang === "ar" ? "مفتوح طوال اليوم" : "Open all day";
    const v = o[key] as { open?: unknown; close?: unknown } | null;
    if (!v || typeof v.open !== "string" || typeof v.close !== "string") return "";
    return `${v.open.replace(/^0(\d)/, "$1")} – ${v.close.replace(/^0(\d)/, "$1")}`;
  });
}

// نصوص جاهزة لقوالب الفخامة lx_* (2026-12-06): لما التاجر يختار قالب منهم، النص بيبقى مناسب للقالب
// (فندق/عيادة/صالون/مطعم/عقارات/شركة) حتى لو نوع النشاط مختلف شوية. مفيش أسعار ولا آراء مألّفة.
export const LUX_TEMPLATE_IDS = ["lx_hotel", "lx_clinic", "lx_salon", "lx_dine", "lx_estate", "lx_corporate"] as const;
export type LuxTemplateId = (typeof LUX_TEMPLATE_IDS)[number];
export const isLuxTemplate = (t: string | undefined | null): t is LuxTemplateId => !!t && (LUX_TEMPLATE_IDS as readonly string[]).includes(t);

export const LUX_STARTERS: Record<Lang, Record<LuxTemplateId, Starter>> = {
  en: {
    lx_hotel: {
      title: "A quiet stay at {name}",
      subtitle: "Calm rooms, warm service and every detail taken care of.",
      about: "{name} is a place to rest{city}. We welcome every guest like family, with clean, comfortable rooms and a team that is always close by.",
      servicesHeading: "Rooms & experiences",
      services: [["Rooms and suites", "Bright, quiet rooms made for a good night's sleep."], ["Breakfast", "Start the day with a fresh breakfast."], ["Guest care", "Our team helps with transport, plans and anything you need."]],
      faq: [["What time is check-in and check-out?", "Send us a message and we will confirm the times for your stay."], ["Can I ask for an early arrival?", "Yes, tell us your time and we will do our best to have your room ready."]],
      cta: ["Plan your stay", "Message us with your dates and we will reply quickly."],
    },
    lx_clinic: {
      title: "Expert care at {name}",
      subtitle: "Specialists who listen, explain and treat you with care.",
      about: "{name} is a clinic{city} built around calm, private and careful care. We take time with every patient and explain each step clearly.",
      servicesHeading: "Our specialties",
      services: [["Consultations", "A full visit with a specialist and a clear plan."], ["Treatments", "Modern treatments in a clean, comfortable room."], ["Follow-up", "We stay with you until you feel better."]],
      faq: [["How do I book a visit?", "Book online or send us a WhatsApp message and we will find a time for you."], ["What should I bring?", "Please bring your ID and any old reports or medicines you take."]],
      cta: ["Book your visit", "Choose a time that suits you — it takes one minute."],
    },
    lx_salon: {
      title: "Beauty, the calm way, at {name}",
      subtitle: "Hair, skin and nails in a quiet place made for you.",
      about: "{name} is a beauty lounge{city} where you can slow down. We use quality products and give every visit our full attention.",
      servicesHeading: "Our treatments",
      services: [["Hair", "Cuts, colour and styling for every occasion."], ["Skin", "Facials and care for fresh, healthy skin."], ["Nails", "Manicure and pedicure with a careful touch."]],
      faq: [["Do I need an appointment?", "Booking ahead means we are ready for you. You can book online or on WhatsApp."], ["Which products do you use?", "Trusted, quality brands. Tell us about anything you are sensitive to."]],
      cta: ["Reserve your moment", "Book your next visit in one minute."],
    },
    lx_dine: {
      title: "An evening to remember at {name}",
      subtitle: "Seasonal dishes, a warm room and service with care.",
      about: "{name} is a restaurant{city} where good food and good company meet. Our kitchen cooks with fresh ingredients every day.",
      servicesHeading: "From our kitchen",
      services: [["Lunch and dinner", "A menu that changes with the season."], ["Private dining", "A quiet table for family and special evenings."], ["Events", "Tell us about your occasion and we will plan it with you."]],
      faq: [["Do you take reservations?", "Yes — send us a message with the day, time and number of guests."], ["Do you have a private room?", "Ask us about private dining for your group."]],
      cta: ["Reserve a table", "Message us and we will keep a table for you."],
    },
    lx_estate: {
      title: "Find your next home with {name}",
      subtitle: "Selected homes and honest advice from start to keys.",
      about: "{name} helps people buy, sell and rent homes{city}. We know the area well and walk with you through every step.",
      servicesHeading: "How we help",
      services: [["Buying", "We find homes that match what you really need."], ["Selling", "Good photos, the right price and serious buyers."], ["Renting", "Homes ready to move in, and clear contracts."]],
      faq: [["Can I see a home before deciding?", "Of course — message us and we will arrange a visit."], ["Do you help with paperwork?", "Yes, we guide you through every document."]],
      cta: ["Let's find your place", "Tell us what you are looking for."],
    },
    lx_corporate: {
      title: "{name} — work done right",
      subtitle: "A trusted team that delivers on time, every time.",
      about: "{name} is a company{city} that helps businesses grow with clear work and honest advice. We listen first, then plan together.",
      servicesHeading: "What we do",
      services: [["Consulting", "Clear advice for your next step."], ["Projects", "We plan, deliver and report on every stage."], ["Support", "A team you can reach when you need it."]],
      faq: [["How do we start?", "Send us a message and we will set a short call."], ["Do you work with small companies?", "Yes, we work with companies of every size."]],
      cta: ["Let's talk", "Tell us about your project — we reply quickly."],
    },
  },
  ar: {
    lx_hotel: {
      title: "إقامة هادئة في {name}",
      subtitle: "غرف مريحة وخدمة دافئة وكل التفاصيل جاهزة.",
      about: "{name} مكان للراحة{city}. نستقبل كل ضيف كأنه من العائلة، بغرف نظيفة ومريحة وفريق بجانبك دائمًا.",
      servicesHeading: "الغرف والتجارب",
      services: [["غرف وأجنحة", "غرف مضيئة وهادئة لنوم مريح."], ["الفطور", "ابدأ يومك بفطور طازج."], ["خدمة الضيوف", "يساعدك فريقنا في المواصلات والخطط وأي شيء تحتاجه."]],
      faq: [["ما مواعيد الوصول والمغادرة؟", "أرسل لنا رسالة ونؤكد لك المواعيد لإقامتك."], ["هل يمكنني الوصول مبكرًا؟", "نعم، أخبرنا بموعدك وسنحاول تجهيز غرفتك."]],
      cta: ["خطّط لإقامتك", "أرسل لنا التواريخ وسنردّ عليك بسرعة."],
    },
    lx_clinic: {
      title: "رعاية متخصصة في {name}",
      subtitle: "أطباء متخصصون يستمعون إليك ويشرحون لك ويعالجونك باهتمام.",
      about: "{name} عيادة{city} تقوم على رعاية هادئة وخاصة ودقيقة. نأخذ وقتنا مع كل مريض ونشرح كل خطوة بوضوح.",
      servicesHeading: "تخصصاتنا",
      services: [["استشارات", "زيارة كاملة مع متخصص وخطة واضحة."], ["علاجات", "علاجات حديثة في مكان نظيف ومريح."], ["متابعة", "نبقى معك حتى تتحسن أكثر."]],
      faq: [["كيف أحجز زيارة؟", "احجز عبر الإنترنت أو راسلنا عبر واتساب وسنجد لك موعدًا."], ["ماذا أحضر معي؟", "أحضر بطاقتك وأي تقارير أو أدوية تتناولها."]],
      cta: ["احجز زيارتك", "اختر الموعد الذي يناسبك، في دقيقة."],
    },
    lx_salon: {
      title: "جمال هادئ في {name}",
      subtitle: "شعر وبشرة وأظافر في مكان هادئ صُمّم لك.",
      about: "{name} صالون تجميل{city} تستمتع فيه بالراحة. نستخدم منتجات جيدة ونهتم بكل زيارة.",
      servicesHeading: "خدماتنا",
      services: [["الشعر", "قص وصبغ وتسريحات لكل مناسبة."], ["البشرة", "تنظيف وعناية لبشرة نضرة وصحية."], ["الأظافر", "مانيكير وباديكير بلمسة دقيقة."]],
      faq: [["هل يجب الحجز مسبقًا؟", "الحجز يجعلنا جاهزين لاستقبالك. احجز عبر الإنترنت أو واتساب."], ["ما المنتجات التي تستخدمونها؟", "ماركات موثوقة. أخبرنا إن كانت لديك حساسية من أي شيء."]],
      cta: ["احجز وقتك", "احجز زيارتك القادمة في دقيقة."],
    },
    lx_dine: {
      title: "سهرة لا تُنسى في {name}",
      subtitle: "طعام موسمي ومكان دافئ وخدمة باهتمام.",
      about: "{name} مطعم{city} يلتقي فيه الطعام اللذيذ بالصحبة الجميلة. يطهو مطبخنا بمكونات طازجة كل يوم.",
      servicesHeading: "من مطبخنا",
      services: [["غداء وعشاء", "قائمة تتغير مع المواسم."], ["عشاء خاص", "طاولة هادئة للعائلة والمناسبات."], ["مناسبات", "أخبرنا بمناسبتك ونجهّزها معك."]],
      faq: [["هل تقبلون الحجوزات؟", "نعم، أرسل لنا اليوم والساعة وعدد الأفراد."], ["هل لديكم مكان خاص؟", "اسألنا عن العشاء الخاص لمجموعتك."]],
      cta: ["احجز طاولة", "راسلنا وسنحجز لك طاولة."],
    },
    lx_estate: {
      title: "اعثر على منزلك القادم مع {name}",
      subtitle: "منازل مختارة ونصيحة صادقة من البداية حتى المفتاح.",
      about: "{name} يساعد الناس على الشراء والبيع والتأجير{city}. نعرف المنطقة جيدًا ونرافقك خطوة بخطوة.",
      servicesHeading: "كيف نساعدك",
      services: [["الشراء", "نجد لك منزلًا يناسب ما تحتاجه فعلًا."], ["البيع", "صور جميلة وسعر مناسب ومشترون جادّون."], ["الإيجار", "منازل جاهزة للسكن وعقود واضحة."]],
      faq: [["هل يمكنني رؤية المنزل قبل أن أقرر؟", "بالتأكيد، راسلنا ونرتّب زيارة."], ["هل تساعدون في الأوراق؟", "نعم، نرافقك في كل ورقة."]],
      cta: ["لنجد مكانك", "أخبرنا عمّا تبحث."],
    },
    lx_corporate: {
      title: "{name} — عمل متقن",
      subtitle: "فريق موثوق يسلّم في الموعد كل مرة.",
      about: "{name} شركة{city} تساعد الشركات على النمو بعمل واضح ونصيحة صادقة. نستمع أولًا ثم نخطط معًا.",
      servicesHeading: "ماذا نفعل",
      services: [["استشارات", "نصيحة واضحة لخطوتك التالية."], ["مشاريع", "نخطط وننفّذ ونُطلعك على كل مرحلة."], ["دعم", "فريق تصل إليه متى احتجت."]],
      faq: [["كيف نبدأ؟", "أرسل لنا رسالة ونحدد مكالمة قصيرة."], ["هل تعملون مع الشركات الصغيرة؟", "نعم، نعمل مع شركات من جميع الأحجام."]],
      cta: ["لنتحدث", "أخبرنا عن مشروعك، ونردّ بسرعة."],
    },
  },
};

// المحتوى الكامل (قبل التحقق بـ contentSchema). aboutText = نص من الـ AI لو اتكتب
export function buildStarterContent(input: GenerateInput, real: RealData, aboutText?: string | null): WebsiteContent {
  const lang = input.language;
  const L = LABELS[lang];
  // قالب فخامة؟ نصه الخاص بيه، غير كده نص نوع النشاط
  const st = isLuxTemplate(input.template) ? LUX_STARTERS[lang][input.template] : (lang === "ar" ? AR : EN)[input.businessType];
  const name = input.brandName.trim();
  const city = input.city.trim();
  const phone = input.phone.replace(/\D/g, "");
  const whatsapp = (input.whatsapp || input.phone).replace(/\D/g, "");
  const photos = input.photoIds;

  const services = real.services.length
    ? real.services.slice(0, 24).map((s, i) => ({ id: `s${i + 1}`, title: s.title.slice(0, 80), text: s.text.slice(0, 400), price: s.price, photoId: null }))
    : st.services.map(([title, text], i) => ({ id: `s${i + 1}`, title, text, price: null, photoId: null }));

  // زرار تاني حسب الخدمة الحقيقية اللي عند الشركة
  const second = real.servicesFrom === "booking" ? "book" : real.servicesFrom === "menu" ? "menu" : real.servicesFrom === "store" ? "shop" : phone ? "call" : null;
  const buttons: { kind: "call" | "whatsapp" | "book" | "menu" | "shop" | "link"; label: string; url: string }[] = [];
  if (whatsapp) buttons.push({ kind: "whatsapp", label: L.whatsapp, url: "" });
  if (second) buttons.push({ kind: second, label: L[second], url: "" });

  const hours = real.hours && real.hours.some((d) => d) ? real.hours : null;
  const on = new Set<string>(["about", "services", "faq", "cta", "contact"]);
  if (photos.length) on.add("gallery");
  if (hours) on.add("hours");
  const order = ["about", "services", "gallery", "team", "stats", "testimonials", "pricing", "faq", "hours", "cta", "contact"];

  return {
    sections: [{ id: "hero", on: true }, ...order.map((id) => ({ id, on: on.has(id) }))],
    variants: {},
    labels: {},
    hero: { title: fill(st.title, name, city, lang).slice(0, 120), subtitle: (input.tagline.trim() || st.subtitle).slice(0, 300), buttons, background: photos.length ? "photo" : "gradient", videoUrl: null, posterPhotoId: null },
    about: { heading: L.about, text: (aboutText?.trim() || fill(st.about, name, city, lang)).slice(0, 3000), photoId: photos[0] ?? null },
    services: { heading: st.servicesHeading, intro: "", items: services },
    gallery: { heading: L.gallery, photoIds: photos },
    team: { heading: "", members: [] },
    stats: { items: [] },
    // آراء العملاء: مابنألفهاش - التاجر يضيفها بنفسه
    testimonials: { heading: "", items: [] },
    pricing: { heading: "", intro: "", plans: [] },
    cta: { title: st.cta[0], text: st.cta[1], buttonKind: whatsapp ? "whatsapp" : "call", buttonLabel: whatsapp ? L.whatsapp : L.call, url: "" },
    faq: { heading: L.faq, items: st.faq.map(([q, a], i) => ({ id: `q${i + 1}`, q, a })) },
    hours: { heading: L.hours, days: hours ?? ["", "", "", "", "", "", ""], note: "" },
    contact: { heading: L.contact, phone, whatsapp, email: "", address: city, mapUrl: "", form: true },
    social: { instagram: "", facebook: "", tiktok: "", x: "", snapchat: "", youtube: "", linkedin: "" },
    floatingWhatsapp: !!whatsapp,
    otherPages: true,
  } as WebsiteContent;
}
