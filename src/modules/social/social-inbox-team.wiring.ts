import { prisma } from "../../config/db";
import { PrismaInboxTeamRepository } from "./social-inbox-team.repository";
import { SocialInboxTeamService } from "./social-inbox-team.service";

// نسخة واحدة (بتتربط في container.ts بخدمة الصندوق عشان إشعار الرسالة الجديدة)
export const socialInboxTeam = new SocialInboxTeamService(new PrismaInboxTeamRepository(prisma));
