// فحص المتغيرات وقت التشغيل (OPS-R-18): تحذيرات واضحة بالاسم بس (من غير أي قيمة) - مابيوقفش السيرفر
type Env = Record<string, string | undefined>;

const TEST_ONLY = ["META_GRAPH_BASE_URL", "MYFATOORAH_BASE_URL", "TIKTOK_API_BASE_URL", "TIKTOK_AUTH_URL", "SNAPCHAT_API_BASE_URL", "SNAPCHAT_AUTH_BASE_URL", "GEMINI_BASE_URL", "BLUESKY_SERVICE_URL", "ARAMEX_BASE_URL", "FEDEX_BASE_URL", "DHL_BASE_URL", "APPLE_APNS_URL", "APPLE_APNS_INSECURE", "EMAIL_OUTBOX_FILE", "VISITOR_COUNTRY_OVERRIDE", "ALLOW_PRIVATE_WEBHOOKS"];

export function envWarnings(env: Env = process.env): string[] {
  const has = (n: string) => Boolean(env[n]?.trim());
  const onRailway = Object.keys(env).some((k) => k.startsWith("RAILWAY_"));
  const out: string[] = [];
  if (onRailway && env.NODE_ENV !== "production") out.push("NODE_ENV is not \"production\" — production-only protections are off");
  if (env.NODE_ENV !== "production" && !onRailway) return out; // تجارب محلية

  if (!has("FRONTEND_BASE_URL")) out.push("FRONTEND_BASE_URL is missing — customers return to localhost after paying online");
  else if (!/^https:\/\//i.test(env.FRONTEND_BASE_URL!.trim())) out.push("FRONTEND_BASE_URL is not an https address");
  if (!has("PUBLIC_API_BASE_URL") && !has("RAILWAY_PUBLIC_DOMAIN")) out.push("PUBLIC_API_BASE_URL is missing — public file, webhook and payment callback links will be wrong");
  if (!has("RESEND_API_KEY") || !has("EMAIL_FROM")) out.push("RESEND_API_KEY / EMAIL_FROM missing — no email is sent");
  if (!has("META_APP_SECRET")) out.push("META_APP_SECRET is missing — WhatsApp / Facebook / Instagram webhooks are rejected");
  if (!has("SOCIAL_TOKEN_KEY")) out.push("SOCIAL_TOKEN_KEY is missing — stored tokens depend on JWT_REFRESH_SECRET (do not change that secret, and do not add this key later without re-encrypting the stored tokens)");
  for (const n of TEST_ONLY) if (has(n)) out.push(`${n} is set — it is for local tests only`);
  for (const n of ["AI_PROVIDER", "SMS_PROVIDER"]) if (env[n]?.trim().toLowerCase() === "fake") out.push(`${n} is "fake" — customers get test results`);
  return out;
}

export function logEnvWarnings() {
  for (const w of envWarnings()) console.warn(`[config] ${w}`);
}
