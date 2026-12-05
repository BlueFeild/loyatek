#!/usr/bin/env node
// أداة شهادة Apple Wallet (بتشتغل على Windows PowerShell من غير openssl):
//   node scripts/apple-wallet-cert.mjs csr [--email you@x.com] [--name "BlueField"] [--dir <folder>]
//      ← بتعمل مفتاح خاص + ملف CSR في فولدر برّه المشروع (الافتراضي: %USERPROFILE%\BlueField-AppleWallet)
//   node scripts/apple-wallet-cert.mjs env <path-to-pass.cer> [--wwdr <AppleWWDRCAG4.cer>] [--dir <folder>] [--print]
//      ← بتحوّل الشهادة اللي نزلت من Apple + المفتاح لقيم Railway (base64) وتكتبها في railway-vars.txt في نفس الفولدر
// المفتاح الخاص والقيم دي أسرار: ماتتحطش في الكود ولا الشات - Railway Variables بس.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let forge;
try {
  forge = require("node-forge"); // جاية مع passkit-generator
} catch {
  console.error("node-forge مش موجود - شغّلي `npm install` في فولدر backend الأول.");
  process.exit(1);
}

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name) => args.includes(`--${name}`);
const dir = path.resolve(opt("dir") || path.join(os.homedir(), "BlueField-AppleWallet"));
const KEY = path.join(dir, "pass-key.pem");
const CSR = path.join(dir, "pass.csr");
const OUT = path.join(dir, "railway-vars.txt");

// الفولدر لازم يبقى برّه المشروع (عشان المفتاح مايتعملوش commit بالغلط)
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
if (dir.toLowerCase().startsWith(repoRoot.toLowerCase())) {
  console.error(`الفولدر ${dir} جوه المشروع - اختاري فولدر برّه (مثلًا ${path.join(os.homedir(), "BlueField-AppleWallet")}).`);
  process.exit(1);
}

function readCert(file) {
  const raw = fs.readFileSync(file);
  const text = raw.toString("latin1");
  if (text.includes("-----BEGIN CERTIFICATE-----")) return forge.pki.certificateFromPem(raw.toString("utf8"));
  // .cer من Apple = DER
  return forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(text)));
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

if (cmd === "csr") {
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(KEY) && !flag("force")) {
    console.error(`فيه مفتاح قديم في ${KEY}. لو عايزة تبدأي من الأول ضيفي --force (الشهادة القديمة مش هتشتغل مع المفتاح الجديد).`);
    process.exit(1);
  }
  console.log("بنعمل مفتاح جديد (ثواني)...");
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = keys.publicKey;
  csr.setSubject([
    { name: "commonName", value: opt("name") || "BlueField Apple Wallet" },
    { name: "emailAddress", value: opt("email") || "support@blue-field.co" },
    { name: "countryName", value: opt("country") || "QA" },
  ]);
  csr.sign(keys.privateKey, forge.md.sha256.create());
  fs.writeFileSync(KEY, forge.pki.privateKeyToPem(keys.privateKey), { mode: 0o600 });
  fs.writeFileSync(CSR, forge.pki.certificationRequestToPem(csr));
  console.log(`\nتمام ✅\n  الملف اللي هترفعيه على Apple: ${CSR}\n  المفتاح الخاص (سري - ماتبعتيهوش لحد): ${KEY}\n`);
  console.log("الخطوة الجاية: ارفعي pass.csr في صفحة الـ Pass Type ID على developer.apple.com ونزّلي pass.cer");
  process.exit(0);
}

if (cmd === "env") {
  const cerPath = args[1];
  if (!cerPath || cerPath.startsWith("--")) {
    console.error("اكتبي مكان ملف الشهادة: node scripts/apple-wallet-cert.mjs env C:\Users\...\Downloads\pass.cer");
    process.exit(1);
  }
  if (!fs.existsSync(KEY)) {
    console.error(`مش لاقية المفتاح ${KEY} - لازم تعملي csr الأول من نفس الجهاز.`);
    process.exit(1);
  }
  const cert = readCert(cerPath);
  const keyPem = fs.readFileSync(KEY, "utf8");
  const key = forge.pki.privateKeyFromPem(keyPem);
  // الشهادة لازم تكون من الـ CSR بتاعنا (نفس المفتاح)
  if (cert.publicKey.n.toString(16) !== key.n.toString(16)) {
    console.error("الشهادة دي مش طالعة من المفتاح اللي على الجهاز ده. اتأكدي إنك رفعتي pass.csr اللي عملناه هنا.");
    process.exit(1);
  }
  const certPem = forge.pki.certificateToPem(cert);
  const passTypeId = cert.subject.getField({ type: "0.9.2342.19200300.100.1.1" })?.value || cert.subject.getField("UID")?.value || "";
  const teamId = cert.subject.getField("OU")?.value || "";
  const expires = cert.validity.notAfter.toISOString().slice(0, 10);

  const wwdrPath = opt("wwdr") || path.join(dir, "AppleWWDRCAG4.cer");
  let wwdrPem = "";
  if (fs.existsSync(wwdrPath)) {
    wwdrPem = forge.pki.certificateToPem(readCert(wwdrPath));
  } else {
    console.warn(`⚠ مش لاقية شهادة Apple WWDR G4 (${wwdrPath}). نزّليها من https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer وحطيها في نفس الفولدر وشغّلي الأمر تاني.`);
  }

  const lines = [
    "# قيم Railway Variables لـ Apple Wallet - سرية. انسخيها في Railway وبعدين امسحي الملف ده.",
    `# الشهادة بتنتهي يوم ${expires} - لازم تتجدد قبلها.`,
    `APPLE_PASS_TYPE_ID=${passTypeId}`,
    `APPLE_TEAM_ID=${teamId}`,
    `APPLE_PASS_CERT_PEM_B64=${b64(certPem)}`,
    `APPLE_PASS_KEY_PEM_B64=${b64(keyPem)}`,
    wwdrPem ? `APPLE_WWDR_PEM_B64=${b64(wwdrPem)}` : "# APPLE_WWDR_PEM_B64= (ناقصة - شوفي التحذير)",
  ];
  fs.writeFileSync(OUT, lines.join("\n") + "\n", { mode: 0o600 });
  console.log(`\nتمام ✅ الشهادة سليمة ومطابقة للمفتاح.\n  Pass Type ID: ${passTypeId}\n  Team ID: ${teamId}\n  بتنتهي: ${expires}\n\nالقيم اتكتبت في: ${OUT}`);
  console.log("افتحيه بـ Notepad وانسخي كل سطر (الاسم = القيمة) في Railway → Variables. ماتبعتيهوش في شات ولا سكرين شوت.");
  if (flag("print")) console.log("\n" + lines.slice(2).join("\n"));
  process.exit(0);
}

console.log(`الاستخدام:
  node scripts/apple-wallet-cert.mjs csr [--email you@x.com] [--dir <folder>]
  node scripts/apple-wallet-cert.mjs env <pass.cer> [--wwdr <AppleWWDRCAG4.cer>] [--dir <folder>] [--print]`);
process.exit(cmd ? 1 : 0);
