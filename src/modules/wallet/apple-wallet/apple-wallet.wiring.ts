// التوصيل الحقيقي (Prisma + passkit-generator + APNs HTTP/2). الاختبارات بتبدّله بـ setAppleWalletService.
import { AppleWalletService } from "./apple-wallet.service";
import { loadAppleWalletConfig, type AppleWalletConfig } from "./apple-wallet.config";
import { PrismaAppleWalletStore } from "./apple-wallet.repository";
import { PasskitPackager } from "./apple-pass.packager";
import { Http2ApnsPusher, type PassPusher } from "./apns.pusher";
import { publicApiBaseUrl } from "../../../utils/public-url";
import { walletCardUrl } from "../wallet-card";

// نفس اتصال APNs طول ما الشهادة هي هي
let pusherCache: { key: string; pusher: PassPusher } | null = null;
function pusherFor(cfg: AppleWalletConfig) {
  const key = `${cfg.passTypeId}:${cfg.certPem.length}`;
  if (!pusherCache || pusherCache.key !== key) pusherCache = { key, pusher: new Http2ApnsPusher(cfg) };
  return pusherCache.pusher;
}

let service = new AppleWalletService({
  config: loadAppleWalletConfig,
  store: new PrismaAppleWalletStore(),
  packager: (cfg) => new PasskitPackager(cfg),
  pusher: pusherFor,
  apiBaseUrl: () => publicApiBaseUrl(),
  cardUrl: walletCardUrl,
});

export function appleWallet() {
  return service;
}

export function setAppleWalletService(s: AppleWalletService) {
  service = s;
}

// في الخلفية - مايأخّرش رد الموظف، وأي فشل في اللوج بس
export function queueApplePassUpdate(tenantId: string, customerId: string) {
  service.passChanged(tenantId, customerId).catch((e) => console.error("[apple-wallet] update failed:", e?.message ?? e));
}
export function queueAppleDesignUpdate(tenantId: string) {
  service.designChanged(tenantId).catch((e) => console.error("[apple-wallet] design update failed:", e?.message ?? e));
}
