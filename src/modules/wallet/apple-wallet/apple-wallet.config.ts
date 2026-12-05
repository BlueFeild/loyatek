// إعدادات Apple Wallet - من متغيرات Railway بس (مافيش ولا سر في الكود).
// لو أي حاجة ناقصة ← الميزة مقفولة (appleWallet:false) ومافيش crash.
export type AppleWalletConfig = {
  passTypeId: string; // pass.co.blue-field.loyalty
  teamId: string; // 10 حروف من حساب Apple Developer
  certPem: string; // شهادة الـ Pass Type ID (PEM)
  keyPem: string; // المفتاح الخاص (PEM)
  keyPassphrase?: string;
  wwdrPem: string; // شهادة Apple WWDR G4 (عامة)
};

function pemFromB64(name: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  try {
    // مقبول: base64 للـ PEM (الطبيعي) أو الـ PEM نفسه لو اتلصق كده
    const text = raw.includes("-----BEGIN") ? raw : Buffer.from(raw, "base64").toString("utf8");
    return text.includes("-----BEGIN") ? text : null;
  } catch {
    return null;
  }
}

let warned = false;
export function loadAppleWalletConfig(): AppleWalletConfig | null {
  const passTypeId = process.env.APPLE_PASS_TYPE_ID?.trim();
  const teamId = process.env.APPLE_TEAM_ID?.trim();
  const certPem = pemFromB64("APPLE_PASS_CERT_PEM_B64");
  const keyPem = pemFromB64("APPLE_PASS_KEY_PEM_B64");
  const wwdrPem = pemFromB64("APPLE_WWDR_PEM_B64");
  if (!passTypeId || !teamId || !certPem || !keyPem || !wwdrPem) {
    // لو حد حط جزء من المتغيرات بس - نقول مرة واحدة في اللوج إيه الناقص
    const some = passTypeId || teamId || certPem || keyPem || wwdrPem;
    if (some && !warned) {
      warned = true;
      const missing = Object.entries({ APPLE_PASS_TYPE_ID: passTypeId, APPLE_TEAM_ID: teamId, APPLE_PASS_CERT_PEM_B64: certPem, APPLE_PASS_KEY_PEM_B64: keyPem, APPLE_WWDR_PEM_B64: wwdrPem })
        .filter(([, v]) => !v)
        .map(([k]) => k);
      console.warn(`[apple-wallet] off — missing or unreadable: ${missing.join(", ")}`);
    }
    return null;
  }
  return { passTypeId, teamId, certPem, keyPem, wwdrPem, keyPassphrase: process.env.APPLE_PASS_KEY_PASSPHRASE || undefined };
}
