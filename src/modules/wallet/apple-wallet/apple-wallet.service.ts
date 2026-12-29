// منطق Apple Wallet: تجهيز الكارت + خدمة الويب اللي الآيفون بيكلمها (تسجيل / تحديث) + إشعار التحديث.
// بيعتمد على interfaces بس (store / packager / pusher) - التوصيل في apple-wallet.wiring.ts.
import { buildApplePassContent, passColors } from "./apple-pass.builder";
import { applePassAuthToken, checkApplePassAuth } from "./apple-wallet.auth";
import type { AppleWalletConfig } from "./apple-wallet.config";
import type { PassImages, PassPackager } from "./apple-pass.packager";
import type { PassPusher } from "./apns.pusher";
import type { AppleWalletStore, PassCustomer, PassData } from "./apple-wallet.repository";
import { benefitsFitRow, logoPngs, namedLogoPngs, stripPngs, type StampArt, type StripInput } from "./apple-pass.art";
import { solidColorPng } from "../png";
import { balanceLabel, memberBenefits, studioOf, tierStatus, unitLabel, type WalletStudio } from "../wallet-studio";

export type AppleWalletDeps = {
  config: () => AppleWalletConfig | null;
  store: AppleWalletStore;
  packager: (cfg: AppleWalletConfig) => PassPackager;
  pusher: (cfg: AppleWalletConfig) => PassPusher;
  apiBaseUrl: () => string; // عنوان الباك إند العام (https على Railway)
  cardUrl: (slug: string, customerId: string) => string;
};

function pngFromDataUrl(dataUrl: string | null): Buffer | null {
  const m = dataUrl ? /^data:image\/png;base64,(.+)$/s.exec(dataUrl) : null;
  return m ? Buffer.from(m[1], "base64") : null;
}

type Settings = PassData["settings"];

// نفس قاعدة الاستوديو: رموز مفصولة بمسافة، أو img:<id> من الصور المرفوعة
export function stampArt(s: Pick<Settings, "stampGlyph" | "stampIconImages">): StampArt[] {
  const images = Array.isArray(s.stampIconImages) ? (s.stampIconImages as { id?: string; dataUrl?: string }[]) : [];
  return (s.stampGlyph ?? "").split(/\s+/).filter(Boolean).slice(0, 6).flatMap((token): StampArt[] => {
    if (!token.startsWith("img:")) return [{ kind: "glyph", glyph: token }];
    const dataUrl = images.find((i) => i?.id === token.slice(4))?.dataUrl;
    return dataUrl ? [{ kind: "image", dataUrl }] : [];
  });
}

const ART = {
  en: { gift: (n: number, r: string) => `Collect ${n} to get: ${r}`, ready: (r: string) => `Your gift is ready: ${r}`, member: "Member", level: "Level" },
  ar: { gift: (n: number, r: string) => `اجمع ${n} من الأختام لتحصل على: ${r}`, ready: (r: string) => `مكافأتك جاهزة: ${r}`, member: "العضو", level: "المستوى" },
};

// Apple بيبعت التاريخ في الهيدر بالثانية - بنقارن بالثانية
const sec = (d: Date) => Math.floor(d.getTime() / 1000);

export class AppleWalletService {
  constructor(private readonly d: AppleWalletDeps) {}

  enabled() {
    return !!this.d.config();
  }

  private async lastModified(c: PassCustomer, settingsUpdatedAt: Date) {
    const touched = await this.d.store.passUpdatedAt(c.tenantId, c.id);
    return [c.createdAt, settingsUpdatedAt, touched].filter(Boolean).reduce((a, b) => (b! > a! ? b : a))!;
  }

  private async render(cfg: AppleWalletConfig, c: PassCustomer) {
    const data = await this.d.store.passData(c.tenantId, c.id);
    if (!data) return null;
    const { content, images } = this.compose(cfg, c, data);
    const file = await this.d.packager(cfg).pack(content, images);
    return { file, lastModified: await this.lastModified(c, data.settings.updatedAt) };
  }

  // معاينة الاستوديو: نفس محتوى وصور البطاقة الحقيقية بالظبط (من غير توقيع)، للتعديلات اللي لسه ما اتحفظتش
  preview(data: PassData, sample: { name: string; balance: number; points: number; code: string }) {
    const c: PassCustomer = { id: "preview", tenantId: "preview", name: sample.name, balance: sample.balance, lifetimePoints: sample.points, memberCode: sample.code, displayCode: sample.code, createdAt: new Date() };
    const { content, images } = this.compose({ passTypeId: "preview", teamId: "preview" }, c, data);
    const url = (b?: Buffer) => (b ? `data:image/png;base64,${b.toString("base64")}` : null);
    return {
      background: content.props.backgroundColor, ink: content.props.foregroundColor, label: content.props.labelColor,
      name: content.props.logoText ?? null,
      logo: url(images["logo@3x.png"] ?? images["logo.png"]), strip: url(images["strip@3x.png"]),
      header: content.headerFields, primary: content.primaryFields, fields: [...content.secondaryFields, ...content.auxiliaryFields],
      code: content.barcode.altText ?? null,
    };
  }

  private compose(cfg: Pick<AppleWalletConfig, "passTypeId" | "teamId">, c: PassCustomer, data: PassData) {
    const s = data.settings;
    const lang = s.waTemplateLang === "ar" ? "ar" : "en";
    const studio = studioOf(s);
    const level = studio.tiersOn ? tierStatus(studio, c.lifetimePoints ?? c.balance, c.manualTierId) : null;
    const benefits = memberBenefits(level, lang);
    // مع الأختام المساحة ضيقة: المزايا القصيرة تنزل جنب "المستوى التالي"
    const inRow = !!benefits && s.engine === "stamp" && !!this.draw(() => benefitsFitRow(benefits.text));
    const strip = this.strip(s, { member: c.name, tierName: level?.tier.name || null, lang, studio, unit: unitLabel(studio, s.engine, lang), balance: c.balance, rewardsAvailable: data.rewardsAvailable, benefits: inRow ? null : benefits });
    const name = studio.storeName || data.tenant.name;
    const logoArt = { dataUrl: s.logoDataUrl, shape: studio.logoShape, size: studio.logoSize, icon: studio.logoIcon, name, ink: studio.textColor ?? passColors(s.themeColor).foregroundColor };
    const named = this.draw(() => namedLogoPngs(logoArt));
    const content = buildApplePassContent({
      strip: !!strip,
      rowBenefits: inRow ? benefits : null,
      hideName: !!named,
      passTypeId: cfg.passTypeId,
      teamId: cfg.teamId,
      webServiceURL: `${this.d.apiBaseUrl()}/api/public/apple-wallet`,
      authToken: applePassAuthToken(c.id),
      business: { name },
      settings: { engine: s.engine, stampCount: s.stampCount, rewardText: s.rewardText, themeColor: s.themeColor, termsText: s.termsText, lang },
      extras: {
        unit: unitLabel(studio, s.engine, lang),
        balanceText: balanceLabel(s.engine, c.balance, s.stampCount),
        serviceTitle: studio.serviceTitle,
        textColor: studio.textColor,
        accentColor: studio.accentColor,
        tierName: level?.tier.name ?? null,
        tierBenefits: level?.tier.benefits || null,
        next: level?.next ? { name: level.next.name, remaining: level.next.remaining } : null,
        code: studio.showCode ? c.displayCode ?? null : null,
      },
      customer: c,
      rewardsAvailable: data.rewardsAvailable,
      cardUrl: this.d.cardUrl(data.tenant.slug, c.id),
    });
    const logo = pngFromDataUrl(s.logoDataUrl);
    const images: PassImages = { "icon.png": logo ?? solidColorPng(s.themeColor, 87), "icon@2x.png": logo ?? solidColorPng(s.themeColor, 174) };
    const art = named ?? this.draw(() => logoPngs(logoArt));
    if (art) Object.assign(images, art);
    else if (logo) { images["logo.png"] = logo; images["logo@2x.png"] = logo; }
    if (strip) Object.assign(images, strip);
    return { content, images };
  }

  // لو الرسم فشل لأي سبب، البطاقة بتطلع بالشكل القديم بدل ما تقف
  private strip(s: Settings, x: { member: string; tierName: string | null; lang: "en" | "ar"; studio: WalletStudio; unit: string; balance: number; rewardsAvailable: number; benefits: { label: string; text: string } | null }) {
    try {
      const { studio } = x, T = ART[x.lang], stamp = s.engine === "stamp";
      const total = Math.max(1, Math.min(20, s.stampCount));
      const icon: StampArt | null = !studio.iconShow ? null : s.centerIconDataUrl ? { kind: "image", dataUrl: s.centerIconDataUrl } : studio.iconGlyph ? { kind: "glyph", glyph: studio.iconGlyph } : null;
      const input: StripInput = {
        rtl: x.lang === "ar",
        ink: studio.textColor ?? passColors(s.themeColor).foregroundColor,
        accent: studio.accentColor,
        serviceTitle: studio.serviceTitle,
        balance: balanceLabel(s.engine, x.balance, s.stampCount),
        unit: x.unit,
        stamps: stamp ? { total, filled: Math.max(0, Math.min(total, x.balance)), icons: stampArt(s) } : null,
        gift: x.rewardsAvailable > 0 ? T.ready(s.rewardText) : stamp ? T.gift(s.stampCount, s.rewardText) : null,
        member: { label: T.member, text: x.member },
        level: x.tierName ? { label: T.level, text: x.tierName } : null,
        benefits: x.benefits,
        icon: icon && { ...icon, mode: studio.iconMode, size: studio.iconSize },
        titleIcon: studio.hideSmallIcons || s.centerIconDataUrl ? null : studio.iconGlyph || null,
      };
      return stripPngs(input);
    } catch (e) {
      console.error("[apple-wallet] strip failed", (e as Error).message);
      return null;
    }
  }

  private draw<T>(f: () => T): T | null {
    try {
      return f();
    } catch (e) {
      console.error("[apple-wallet] logo failed", (e as Error).message);
      return null;
    }
  }

  // تنزيل الكارت من صفحة "كارتي" (اللي نادى اتأكد من التوكن والشركة)
  async passForCustomer(tenantId: string, customerId: string) {
    const cfg = this.d.config();
    if (!cfg) return null;
    const c = await this.d.store.findCustomerInTenant(tenantId, customerId);
    return c ? this.render(cfg, c) : null;
  }

  // عميل + توكن Apple صح + نوع الكارت بتاعنا + الشركة شغالة
  private async authorized(passTypeId: string, serial: string, auth: string | undefined) {
    const cfg = this.d.config();
    if (!cfg) return { status: 404 as const };
    if (passTypeId !== cfg.passTypeId) return { status: 404 as const };
    if (!checkApplePassAuth(auth, serial)) return { status: 401 as const };
    const c = await this.d.store.findCustomer(serial);
    if (!c || !(await this.d.store.isTenantLive(c.tenantId))) return { status: 404 as const };
    return { status: 200 as const, cfg, customer: c };
  }

  async register(device: string, passTypeId: string, serial: string, auth: string | undefined, pushToken: unknown) {
    const a = await this.authorized(passTypeId, serial, auth);
    if (a.status !== 200) return a.status;
    if (typeof pushToken !== "string" || !pushToken || pushToken.length > 200) return 400;
    const created = await this.d.store.register({ tenantId: a.customer.tenantId, device, passTypeId, serial, pushToken });
    return created ? 201 : 200;
  }

  async unregister(device: string, passTypeId: string, serial: string, auth: string | undefined) {
    const cfg = this.d.config();
    if (!cfg || passTypeId !== cfg.passTypeId) return 404;
    if (!checkApplePassAuth(auth, serial)) return 401;
    const c = await this.d.store.findCustomer(serial);
    if (c) await this.d.store.unregister(c.tenantId, device, passTypeId, serial);
    return 200;
  }

  async updatedSerials(device: string, passTypeId: string, since: string | undefined) {
    const cfg = this.d.config();
    if (!cfg || passTypeId !== cfg.passTypeId) return null;
    const ms = since && /^\d{1,15}$/.test(since) ? Number(since) : null;
    const r = await this.d.store.serialsForDevice(device, passTypeId, ms !== null ? new Date(ms) : null);
    if (!r.serials.length) return null;
    return { serialNumbers: r.serials, lastUpdated: String((r.lastUpdated ?? new Date()).getTime()) };
  }

  async latestPass(passTypeId: string, serial: string, auth: string | undefined, ifModifiedSince: string | undefined) {
    const a = await this.authorized(passTypeId, serial, auth);
    if (a.status !== 200) return { status: a.status };
    const out = await this.render(a.cfg, a.customer);
    if (!out) return { status: 404 as const };
    const since = ifModifiedSince ? Date.parse(ifModifiedSince) : NaN;
    if (!Number.isNaN(since) && sec(out.lastModified) <= Math.floor(since / 1000)) return { status: 304 as const, lastModified: out.lastModified };
    return { status: 200 as const, file: out.file, lastModified: out.lastModified };
  }

  // بعد ختم / هدية / تسليم / تعديل رصيد: نعلّم الكارت إنه اتغير ونبعت push لكل موبايل عليه الكارت
  async passChanged(tenantId: string, customerId: string) {
    const cfg = this.d.config();
    if (!cfg) return;
    await this.d.store.touch(tenantId, customerId);
    await this.pushAll(cfg, tenantId, await this.d.store.pushTokens(tenantId, customerId));
  }

  // التاجر غيّر شكل الكارت (لون/لوجو/هدية) → كل الكروت تتحدث
  async designChanged(tenantId: string) {
    const cfg = this.d.config();
    if (!cfg) return;
    await this.d.store.touch(tenantId);
    await this.pushAll(cfg, tenantId, await this.d.store.pushTokens(tenantId));
  }

  private async pushAll(cfg: AppleWalletConfig, tenantId: string, tokens: string[]) {
    if (!tokens.length) return;
    const pusher = this.d.pusher(cfg);
    for (const token of tokens) {
      const r = await pusher.push(token);
      // 410 = الموبايل شال الكارت أو التوكن مابقاش صالح
      if (r.status === 410 || r.reason === "BadDeviceToken" || r.reason === "Unregistered") await this.d.store.dropPushToken(tenantId, token);
      else if (!r.ok) console.warn(`[apple-wallet] push failed (${r.status} ${r.reason ?? ""})`);
    }
  }
}
