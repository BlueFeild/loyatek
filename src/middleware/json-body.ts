import express, { type Request, type RequestHandler } from "express";
import { hasSignedAccessToken } from "../utils/jwt";

// نسخة خام من الطلب - لازمة للتأكد من توقيع Meta / SkipCash على الـ webhooks
const keepRawBody = (req: unknown, _res: unknown, buf: Buffer) => {
  (req as { rawBody?: Buffer }).rawBody = buf;
};

// حد حجم الـ JSON حسب المسار (OPS-R-01): الصفحات العامة والدخول مابيبعتوش صور، فـ 100KB كفاية جدًا.
// قبل كده أي زائر من غير حساب كان يقدر يبعت 10MB ويوقّف السيرفر في التحليل والفحص
export const JSON_LIMITS = { public: "100kb", webhook: "3mb", app: "10mb", big: "30mb" } as const;

const parsers: Record<keyof typeof JSON_LIMITS, RequestHandler> = {
  public: express.json({ limit: JSON_LIMITS.public, verify: keepRawBody }),
  // Meta بتجمّع أحداث كتير في طلب واحد (موثّق لحد 3MB) وبتوقّعه
  webhook: express.json({ limit: JSON_LIMITS.webhook, verify: keepRawBody }),
  // الداشبورد: صور بالـ base64 (لوجو، أصناف، أغلفة)
  app: express.json({ limit: JSON_LIMITS.app, verify: keepRawBody }),
  // ملفات Link-in-Bio لحد 20MB وقوالب واتساب (فيديو 16MB) - بالـ base64 بيكبروا حوالي الثلث
  big: express.json({ limit: JSON_LIMITS.big }),
};

const BIG_JSON_PATHS = new Set(["/api/linktree/links/file", "/api/whatsapp/templates"]);

// الأحجام الكبيرة للداشبورد بس: من غير توكن دخول موقّع = 100KB على أي مسار (هيدر مزوّر مابيفتحش حاجة)
export function jsonLimitFor(method: string, rawPath: string, signedIn: () => boolean): keyof typeof JSON_LIMITS {
  // express بيقبل حروف كبيرة في المسار - الحد مايتعداش بيها
  const path = rawPath.toLowerCase();
  if (path.startsWith("/api/public/whatsapp/") || path.startsWith("/api/public/social/webhook")) return "webhook";
  if (path.startsWith("/api/public/") || path.startsWith("/api/auth/") || path.startsWith("/s/")) return "public";
  if (!signedIn()) return "public";
  if (method === "POST" && BIG_JSON_PATHS.has(path)) return "big";
  return "app";
}

export const jsonBody: RequestHandler = (req: Request, res, next) => parsers[jsonLimitFor(req.method, req.path, () => hasSignedAccessToken(req.headers.authorization))](req, res, next);
