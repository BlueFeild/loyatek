import { prisma } from "../../config/db";
import { PlatformHealthProbe } from "./social-health.gateway";
import { PrismaHealthRepository } from "./social-health.repository";
import { SocialHealthService } from "./social-health.service";
import { PrismaSocialRepository } from "./social.repository";
import { SocialTokenService } from "./social-token.service";
import { TikTokGateway } from "./tiktok.gateway";
import { SnapchatGateway } from "./snapchat.gateway";
import { BlueskyGateway } from "./bluesky.gateway";

// التوصيل هنا (مش في container.ts) عشان مايحصلش import دائري، ونفس فكرة promo.wiring
const tiktok = new TikTokGateway();
const snapchat = new SnapchatGateway();
const bluesky = new BlueskyGateway();
const tokens = new SocialTokenService(new PrismaSocialRepository(prisma), { TIKTOK: tiktok, SNAPCHAT: snapchat });

export const socialHealthService = new SocialHealthService(
  new PrismaHealthRepository(prisma, tokens),
  new PlatformHealthProbe({
    tiktokCreatorInfo: tiktok.enabled ? (t) => tiktok.creatorInfo(t) : undefined,
    snapchatProfile: snapchat.enabled ? (t) => snapchat.myProfile(t) : undefined,
    blueskyConnect: (h, p) => bluesky.connect(h, p),
  }),
  () => {
    const meta = Boolean(process.env.META_APP_ID?.trim() && process.env.META_SOCIAL_CONFIG_ID?.trim() && process.env.META_APP_SECRET?.trim());
    return { meta, tiktok: tiktok.enabled, snapchat: snapchat.enabled, bluesky: true };
  }
);
