// منطق Apple Wallet: تجهيز الكارت + خدمة الويب اللي الآيفون بيكلمها (تسجيل / تحديث) + إشعار التحديث.
// بيعتمد على interfaces بس (store / packager / pusher) - التوصيل في apple-wallet.wiring.ts.
import { buildApplePassContent } from "./apple-pass.builder";
import { applePassAuthToken, checkApplePassAuth } from "./apple-wallet.auth";
import type { AppleWalletConfig } from "./apple-wallet.config";
import type { PassImages, PassPackager } from "./apple-pass.packager";
import type { PassPusher } from "./apns.pusher";
import type { AppleWalletStore, PassCustomer } from "./apple-wallet.repository";
import { solidColorPng } from "../png";
import { balanceLabel, studioOf, tierStatus, unitLabel } from "../wallet-studio";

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
    const s = data.settings;
    const lang = s.waTemplateLang === "ar" ? "ar" : "en";
    const studio = studioOf(s);
    const level = studio.tiersOn ? tierStatus(studio, c.lifetimePoints ?? c.balance, c.manualTierId) : null;
    const content = buildApplePassContent({
      passTypeId: cfg.passTypeId,
      teamId: cfg.teamId,
      webServiceURL: `${this.d.apiBaseUrl()}/api/public/apple-wallet`,
      authToken: applePassAuthToken(c.id),
      business: { name: studio.storeName || data.tenant.name },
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
    if (logo) { images["logo.png"] = logo; images["logo@2x.png"] = logo; }
    const file = await this.d.packager(cfg).pack(content, images);
    return { file, lastModified: await this.lastModified(c, s.updatedAt) };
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
