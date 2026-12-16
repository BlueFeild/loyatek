// localhost مسموح في CORS للتطوير المحلي بس (SEC-R-12): على السيرفر الحقيقي أي برنامج شغال على جهاز
// المستخدم على نفس البورت كان بيتعامل كإنه موقعنا. محتاجة تجربي فرونت محلي على السيرفر؟ ضيفيه في ALLOWED_ORIGINS
export function devOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const live = env.NODE_ENV === "production" || Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT || env.RAILWAY_PUBLIC_DOMAIN);
  return live ? [] : ["http://localhost:5173", "http://localhost:4173"];
}
