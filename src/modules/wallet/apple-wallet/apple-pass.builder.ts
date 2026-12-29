// محتوى الكارت (pass.json) - دالة نقية من غير أي توقيع، عشان تتختبر لوحدها.
export type ApplePassInput = {
  passTypeId: string;
  teamId: string;
  webServiceURL: string; // .../api/public/apple-wallet
  authToken: string;
  business: { name: string };
  settings: { engine: string; stampCount: number; rewardText: string; themeColor: string; termsText: string; lang: "en" | "ar" };
  // من استوديو البطاقة (اختياري)
  extras?: { unit: string; balanceText: string; serviceTitle: string; textColor: string | null; accentColor: string; tierName: string | null; tierBenefits: string | null; next: { name: string; remaining: number } | null; code: string | null };
  customer: { id: string; name: string; balance: number; memberCode: string };
  rewardsAvailable: number;
  cardUrl: string;
  rowBenefits?: { label: string; text: string } | null; // المزايا جنب المستوى التالي (زي المعاينة)
  hideName?: boolean; // الاسم مرسوم جوه صورة الشعار (الأسماء الطويلة Apple بتقصها)
  strip?: boolean; // الرصيد والعنوان والمزايا مرسومين في الصورة العريضة (apple-pass.art.ts)
};

export type ApplePassField = { key: string; label: string; value: string | number; changeMessage?: string; textAlignment?: string };

export type ApplePassContent = {
  props: Record<string, unknown>; // الحاجات اللي في أول pass.json
  headerFields: ApplePassField[];
  primaryFields: ApplePassField[];
  secondaryFields: ApplePassField[];
  auxiliaryFields: ApplePassField[];
  backFields: ApplePassField[];
  barcode: { message: string; format: "PKBarcodeFormatQR"; messageEncoding: "iso-8859-1"; altText?: string };
};

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [15, 23, 42];
}

// لون الكتابة: أبيض على الخلفيات الغامقة، كحلي على الفاتحة
export function passColors(themeColor: string) {
  const [r, g, b] = hexToRgb(themeColor);
  const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
  return {
    backgroundColor: `rgb(${r}, ${g}, ${b})`,
    foregroundColor: light ? "rgb(15, 23, 42)" : "rgb(255, 255, 255)",
    labelColor: light ? "rgb(51, 65, 85)" : "rgb(186, 230, 253)",
  };
}

const T = {
  en: { stamps: "Stamps", points: "Points", member: "Member", reward: "Your gift", ready: "Gifts ready", how: "How it works", card: "My card", terms: "Terms", tier: "Level", next: "Next level", toGo: (n: number, name: string) => `${n} to go · ${name}`, howText: (n: number, r: string) => `Show this QR at the counter on every visit. Collect ${n} stamps and get ${r}.`, pointsHow: "Show this QR at the counter on every visit to collect points.", stampMsg: "Stamps: %@", pointsMsg: "Points: %@", readyMsg: "🎁 Gifts ready: %@" },
  ar: { stamps: "الأختام", points: "النقاط", member: "العضو", reward: "مكافأتك", ready: "المكافآت الجاهزة", how: "طريقة الاستخدام", card: "بطاقتي", terms: "الشروط والأحكام", tier: "المستوى", next: "المستوى التالي", toGo: (n: number, name: string) => `باقي ${n} · ${name}`, howText: (n: number, r: string) => `اعرض رمز QR على الكاشير في كل زيارة. اجمع ${n} من الأختام لتحصل على ${r}.`, pointsHow: "اعرض رمز QR على الكاشير في كل زيارة لتجمع النقاط.", stampMsg: "الأختام: %@", pointsMsg: "النقاط: %@", readyMsg: "🎁 المكافآت الجاهزة: %@" },
};

// اسم المستوى ممكن يكون بلغة غير لغة البطاقة: بنعزله عشان ترتيب الكلام ما يتلخبطش
function nextText(t: (typeof T)["en"], lang: "en" | "ar", next: { name: string; remaining: number }) {
  return `${lang === "ar" ? "\u200f" : "\u200e"}${t.toGo(next.remaining, `\u2068${next.name}\u2069`)}`;
}

// عناوين هادية بلون الكتابة نفسه (زي المعاينة)
const hexInk = (theme: string) => (passColors(theme).foregroundColor.match(/\d+/g) ?? []).map(Number);
const softLabel = (ink: number[], bg: number[]) => `rgb(${ink.map((v, k) => Math.round(v * 0.75 + bg[k] * 0.25)).join(", ")})`;

export function buildApplePassContent(i: ApplePassInput): ApplePassContent {
  const t = T[i.settings.lang];
  const stamp = i.settings.engine === "stamp";
  const n = Math.max(1, i.settings.stampCount);
  const x = i.extras;
  const own = x?.textColor ? hexToRgb(x.textColor) : null;
  const accent = x ? hexToRgb(x.accentColor) : null;
  const unit = x?.unit ?? (stamp ? t.stamps : t.points);
  const balanceChange = x ? `${unit.replace(/%/g, "")}: %@` : stamp ? t.stampMsg : t.pointsMsg;
  const shown = x ? x.balanceText : stamp ? `${Math.min(i.customer.balance, n)} / ${n}` : String(i.customer.balance);
  return {
    props: {
      formatVersion: 1,
      passTypeIdentifier: i.passTypeId,
      teamIdentifier: i.teamId,
      serialNumber: i.customer.id,
      organizationName: i.business.name.slice(0, 60),
      description: `${i.business.name} loyalty card`.slice(0, 100),
      ...(i.hideName ? {} : { logoText: i.business.name.slice(0, 30) }),
      authenticationToken: i.authToken,
      webServiceURL: i.webServiceURL,
      sharingProhibited: true,
      ...(i.strip ? { suppressStripShine: true } : {}),
      ...passColors(i.settings.themeColor),
      ...(own ? { foregroundColor: `rgb(${own.join(", ")})` } : {}),
      // لون التمييز للعناوين - بس لو التاجر اختار ألوانه بنفسه
      ...(i.strip ? { labelColor: softLabel(own ?? hexInk(i.settings.themeColor), hexToRgb(i.settings.themeColor)) } : own && accent ? { labelColor: `rgb(${accent.join(", ")})` } : {}),
    },
    headerFields: i.strip ? [] : [{ key: "balance", label: unit, value: shown, changeMessage: balanceChange }],
    primaryFields: i.strip ? [] : [stamp ? { key: "reward", label: t.reward, value: i.settings.rewardText.slice(0, 60) } : { key: "reward", label: x?.serviceTitle || unit, value: shown }],
    secondaryFields: i.strip ? (i.rowBenefits ? [{ key: "benefits-row", label: i.rowBenefits.label, value: i.rowBenefits.text }] : []) : [{ key: "member", label: t.member, value: i.customer.name.slice(0, 40) }, ...(x?.tierName ? [{ key: "tier", label: t.tier, value: x.tierName, textAlignment: "PKTextAlignmentRight" }] : [])],
    auxiliaryFields: [...(x?.next ? [{ key: "next", label: t.next, value: nextText(t, i.settings.lang, x.next) }] : []), ...(i.strip ? [] : [{ key: "ready", label: t.ready, value: i.rewardsAvailable, changeMessage: t.readyMsg }])],
    backFields: [
      // Apple بتبعت إشعار التغيير من أي حقل، حتى اللي في ظهر البطاقة
      ...(i.strip ? [{ key: "balance", label: unit, value: shown, changeMessage: balanceChange }, { key: "ready", label: t.ready, value: i.rewardsAvailable, changeMessage: t.readyMsg }] : []),
      ...(x?.tierName && x.tierBenefits ? [{ key: "benefits", label: `${t.tier}: ${x.tierName}`, value: x.tierBenefits }] : []),
      { key: "how", label: t.how, value: stamp ? t.howText(n, i.settings.rewardText) : t.pointsHow },
      { key: "card", label: t.card, value: i.cardUrl },
      { key: "terms", label: t.terms, value: i.settings.termsText.slice(0, 4000) },
    ],
    barcode: { message: i.customer.memberCode, format: "PKBarcodeFormatQR", messageEncoding: "iso-8859-1", ...(x?.code ? { altText: x.code } : {}) },
  };
}
