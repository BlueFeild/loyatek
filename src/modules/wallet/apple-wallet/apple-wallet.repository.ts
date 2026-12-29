// كل الوصول للداتابيز الخاص بـ Apple Wallet (Prisma بس) - كل استعلام فيه tenantId.
import { prisma } from "../../../config/db";
import { isModuleLive } from "../../../utils/platform-config";
import { getOrCreateWalletSettings } from "../wallet.service";

export type PassCustomer = { id: string; tenantId: string; name: string; balance: number; memberCode: string; createdAt: Date; displayCode?: string | null; lifetimePoints?: number; manualTierId?: string | null };
export type PassData = {
  tenant: { name: string; slug: string };
  settings: { engine: string; stampCount: number; rewardText: string; themeColor: string; termsText: string; waTemplateLang: string; logoDataUrl: string | null; updatedAt: Date; studio?: unknown; centerLabel?: string; centerRingColor?: string; stampGlyph?: string; stampIconImages?: unknown; centerIconDataUrl?: string | null };
  rewardsAvailable: number;
};

export interface AppleWalletStore {
  findCustomer(customerId: string): Promise<PassCustomer | null>;
  findCustomerInTenant(tenantId: string, customerId: string): Promise<PassCustomer | null>;
  isTenantLive(tenantId: string): Promise<boolean>;
  passData(tenantId: string, customerId: string): Promise<PassData | null>;
  passUpdatedAt(tenantId: string, serial: string): Promise<Date | null>;
  register(r: { tenantId: string; device: string; passTypeId: string; serial: string; pushToken: string }): Promise<boolean>;
  unregister(tenantId: string, device: string, passTypeId: string, serial: string): Promise<void>;
  serialsForDevice(device: string, passTypeId: string, since: Date | null): Promise<{ serials: string[]; lastUpdated: Date | null }>;
  touch(tenantId: string, customerId?: string): Promise<void>;
  pushTokens(tenantId: string, customerId?: string): Promise<string[]>;
  dropPushToken(tenantId: string, pushToken: string): Promise<void>;
}

const CUSTOMER = { id: true, tenantId: true, name: true, balance: true, memberCode: true, createdAt: true, displayCode: true, lifetimePoints: true, manualTierId: true } as const;

export class PrismaAppleWalletStore implements AppleWalletStore {
  findCustomer(customerId: string) {
    return prisma.walletCustomer.findUnique({ where: { id: customerId }, select: CUSTOMER });
  }

  findCustomerInTenant(tenantId: string, customerId: string) {
    return prisma.walletCustomer.findFirst({ where: { id: customerId, tenantId }, select: CUSTOMER });
  }

  async isTenantLive(tenantId: string) {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    return !!tenant && (await isModuleLive(tenant, "wallet"));
  }

  async passData(tenantId: string, customerId: string): Promise<PassData | null> {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } });
    if (!tenant?.slug) return null;
    const s = await getOrCreateWalletSettings(tenantId);
    const rewardsAvailable = await prisma.walletReward.count({ where: { tenantId, customerId, status: "AVAILABLE" } });
    return { tenant: { name: tenant.name, slug: tenant.slug }, settings: s as PassData["settings"], rewardsAvailable };
  }

  async passUpdatedAt(tenantId: string, serial: string) {
    const row = await prisma.appleWalletPass.findFirst({ where: { tenantId, serialNumber: serial } });
    return row?.updatedAt ?? null;
  }

  // true = تسجيل جديد (201)، false = كان موجود (200)
  async register(r: { tenantId: string; device: string; passTypeId: string; serial: string; pushToken: string }) {
    const key = { deviceLibraryIdentifier: r.device, passTypeIdentifier: r.passTypeId, serialNumber: r.serial };
    const existing = await prisma.appleWalletRegistration.findUnique({ where: { deviceLibraryIdentifier_passTypeIdentifier_serialNumber: key } });
    // الموبايل ليه push token واحد - نحدّثه في كل تسجيلاته عند نفس الشركة
    await prisma.appleWalletRegistration.updateMany({ where: { tenantId: r.tenantId, deviceLibraryIdentifier: r.device }, data: { pushToken: r.pushToken } });
    await prisma.appleWalletPass.upsert({ where: { serialNumber: r.serial }, create: { serialNumber: r.serial, tenantId: r.tenantId }, update: {} });
    if (existing) return false;
    try {
      await prisma.appleWalletRegistration.create({ data: { tenantId: r.tenantId, ...key, pushToken: r.pushToken } });
      return true;
    } catch (e: any) {
      if (e?.code === "P2002") return false; // طلبين في نفس اللحظة
      throw e;
    }
  }

  async unregister(tenantId: string, device: string, passTypeId: string, serial: string) {
    await prisma.appleWalletRegistration.deleteMany({ where: { tenantId, deviceLibraryIdentifier: device, passTypeIdentifier: passTypeId, serialNumber: serial } });
  }

  // الموبايل بيسأل: إيه الكروت اللي اتغيرت عندي من آخر مرة؟ (الموبايل ممكن يكون عليه كروت من أكتر من شركة)
  async serialsForDevice(device: string, passTypeId: string, since: Date | null) {
    const regs = await prisma.appleWalletRegistration.findMany({ where: { deviceLibraryIdentifier: device, passTypeIdentifier: passTypeId }, select: { serialNumber: true, tenantId: true } });
    if (!regs.length) return { serials: [], lastUpdated: null };
    const passes = await prisma.appleWalletPass.findMany({
      where: { OR: regs.map((r) => ({ serialNumber: r.serialNumber, tenantId: r.tenantId })), ...(since ? { updatedAt: { gt: since } } : {}) },
    });
    const lastUpdated = passes.reduce<Date | null>((m, p) => (!m || p.updatedAt > m ? p.updatedAt : m), null);
    return { serials: passes.map((p) => p.serialNumber), lastUpdated };
  }

  async touch(tenantId: string, customerId?: string) {
    const now = new Date();
    if (customerId) {
      await prisma.appleWalletPass.updateMany({ where: { tenantId, serialNumber: customerId }, data: { updatedAt: now } });
    } else {
      await prisma.appleWalletPass.updateMany({ where: { tenantId }, data: { updatedAt: now } });
    }
  }

  async pushTokens(tenantId: string, customerId?: string) {
    const rows = await prisma.appleWalletRegistration.findMany({ where: { tenantId, ...(customerId ? { serialNumber: customerId } : {}) }, select: { pushToken: true }, distinct: ["pushToken"] });
    return rows.map((r) => r.pushToken);
  }

  async dropPushToken(tenantId: string, pushToken: string) {
    await prisma.appleWalletRegistration.deleteMany({ where: { tenantId, pushToken } });
  }
}
