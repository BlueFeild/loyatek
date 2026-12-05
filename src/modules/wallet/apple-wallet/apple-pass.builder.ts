// محتوى الكارت (pass.json) - دالة نقية من غير أي توقيع، عشان تتختبر لوحدها.
export type ApplePassInput = {
  passTypeId: string;
  teamId: string;
  webServiceURL: string; // .../api/public/apple-wallet
  authToken: string;
  business: { name: string };
  settings: { engine: string; stampCount: number; rewardText: string; themeColor: string; termsText: string; lang: "en" | "ar" };
  customer: { id: string; name: string; balance: number; memberCode: string };
  rewardsAvailable: number;
  cardUrl: string;
};

export type ApplePassField = { key: string; label: string; value: string | number; changeMessage?: string; textAlignment?: string };

export type ApplePassContent = {
  props: Record<string, unknown>; // الحاجات اللي في أول pass.json
  headerFields: ApplePassField[];
  primaryFields: ApplePassField[];
  secondaryFields: ApplePassField[];
  auxiliaryFields: ApplePassField[];
  backFields: ApplePassField[];
  barcode: { message: string; format: "PKBarcodeFormatQR"; messageEncoding: "iso-8859-1" };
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
  en: { stamps: "Stamps", points: "Points", member: "Member", reward: "Your gift", ready: "Gifts ready", how: "How it works", card: "My card", terms: "Terms", howText: (n: number, r: string) => `Show this QR at the counter on every visit. Collect ${n} stamps and get ${r}.`, pointsHow: "Show this QR at the counter on every visit to collect points.", stampMsg: "Stamps: %@", pointsMsg: "Points: %@", readyMsg: "🎁 Gifts ready: %@" },
  ar: { stamps: "الأختام", points: "النقاط", member: "العضو", reward: "هديتك", ready: "هدايا جاهزة", how: "إزاي بيشتغل", card: "كارتي", terms: "الشروط", howText: (n: number, r: string) => `ورّي الـ QR ده عند الكاشير كل زيارة. جمّع ${n} أختام وخد ${r}.`, pointsHow: "ورّي الـ QR ده عند الكاشير كل زيارة عشان تجمع نقاط.", stampMsg: "الأختام: %@", pointsMsg: "النقاط: %@", readyMsg: "🎁 هدايا جاهزة: %@" },
};

export function buildApplePassContent(i: ApplePassInput): ApplePassContent {
  const t = T[i.settings.lang];
  const stamp = i.settings.engine === "stamp";
  const n = Math.max(1, i.settings.stampCount);
  const shown = stamp ? `${Math.min(i.customer.balance, n)} / ${n}` : String(i.customer.balance);
  return {
    props: {
      formatVersion: 1,
      passTypeIdentifier: i.passTypeId,
      teamIdentifier: i.teamId,
      serialNumber: i.customer.id,
      organizationName: i.business.name.slice(0, 60),
      description: `${i.business.name} loyalty card`.slice(0, 100),
      logoText: i.business.name.slice(0, 30),
      authenticationToken: i.authToken,
      webServiceURL: i.webServiceURL,
      sharingProhibited: true,
      ...passColors(i.settings.themeColor),
    },
    headerFields: [{ key: "balance", label: stamp ? t.stamps : t.points, value: shown, changeMessage: stamp ? t.stampMsg : t.pointsMsg }],
    primaryFields: [{ key: "reward", label: t.reward, value: stamp ? i.settings.rewardText.slice(0, 60) : shown }],
    secondaryFields: [{ key: "member", label: t.member, value: i.customer.name.slice(0, 40) }],
    auxiliaryFields: [{ key: "ready", label: t.ready, value: i.rewardsAvailable, changeMessage: t.readyMsg }],
    backFields: [
      { key: "how", label: t.how, value: stamp ? t.howText(n, i.settings.rewardText) : t.pointsHow },
      { key: "card", label: t.card, value: i.cardUrl },
      { key: "terms", label: t.terms, value: i.settings.termsText.slice(0, 1000) },
    ],
    barcode: { message: i.customer.memberCode, format: "PKBarcodeFormatQR", messageEncoding: "iso-8859-1" },
  };
}
