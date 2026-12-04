import { prisma } from "../../config/db";
import { AiAssetRepository } from "./ai-asset.repository";
import { AiLibraryRepository } from "./ai-library.repository";
import { AiLibraryService } from "./ai-library.service";

// التوصيل هنا (مش في container.ts) عشان نقلل التعارض مع الشغل التاني على نفس الملف
export const aiLibraryService = new AiLibraryService(new AiLibraryRepository(prisma), new AiAssetRepository(prisma));
