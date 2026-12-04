import { prisma } from "../../config/db";
import { AiGenerationRepository } from "./ai-generation.repository";
import { AiAssetRepository } from "./ai-asset.repository";
import { PrismaPosterSourceReader } from "./poster-sources.repository";
import { OwnMediaService } from "./own-media.service";

// التوصيل هنا (مش في container.ts) عشان نقلل التعارض مع الشغل التاني على نفس الملف
export const ownMediaService = new OwnMediaService(new AiGenerationRepository(prisma), new AiAssetRepository(prisma), new PrismaPosterSourceReader(prisma));
