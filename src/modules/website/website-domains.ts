// دومينات الموقع التعريفي - الأجزاء "النقية" (من غير قاعدة بيانات ولا شبكة) عشان تتختبر بسهولة

export const RESERVED_SUBDOMAINS = new Set([
  "www", "api", "digital", "app", "apps", "admin", "mail", "email", "smtp", "imap", "pop", "ftp", "sites", "site", "blog",
  "shop", "store", "help", "support", "status", "static", "cdn", "assets", "img", "images", "media", "files", "docs",
  "dashboard", "login", "signup", "account", "billing", "pay", "payments", "checkout", "dev", "test", "staging", "demo",
  "ns", "ns1", "ns2", "mx", "webmail", "cpanel", "autodiscover", "bluefield", "blue-field", "loyatek", "root", "w",
]);

export function rootDomain(): string {
  return normalizeHost(process.env.WEBSITE_ROOT_DOMAIN || "blue-field.co") || "blue-field.co";
}
export function cnameTarget(): string {
  return normalizeHost(process.env.WEBSITE_CNAME_TARGET || "sites.blue-field.co") || "sites.blue-field.co";
}

// "https://WWW.Example.com:443/path?x" → "www.example.com" ؛ غلط → null
export function normalizeHost(input: string | null | undefined): string | null {
  if (!input) return null;
  let h = String(input).trim().toLowerCase();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  h = h.split(/[/?#]/)[0];
  h = h.replace(/:\d+$/, "").replace(/\.$/, "");
  if (h.includes("@")) return null;
  if (h.length < 3 || h.length > 253) return null;
  const labels = h.split(".");
  if (labels.length < 2) return null;
  for (const l of labels) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) return null;
  }
  // آخر جزء لازم يبقى حروف (مش IP)
  if (!/^[a-z]{2,63}$/.test(labels[labels.length - 1]) && !/^xn--[a-z0-9-]+$/.test(labels[labels.length - 1])) return null;
  return h;
}

// رسالة الغلط لو الاسم مش مقبول، و null لو تمام
export function subdomainProblem(sub: string): string | null {
  if (sub.length < 3 || sub.length > 40) return "The name must be 3 to 40 characters.";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(sub)) return "Use small English letters, numbers and dashes only (not at the start or end).";
  if (sub.includes("--")) return "Two dashes in a row aren't allowed.";
  if (RESERVED_SUBDOMAINS.has(sub)) return "This name is reserved. Please pick another one.";
  return null;
}

// دومين بتاعنا؟ (blue-field.co وأي حاجة تحته)
export function isOurDomain(host: string, root = rootDomain()): boolean {
  const ours = [root, "blue-field.co", "railway.app", "up.railway.app", "localhost"];
  return ours.some((d) => host === d || host.endsWith("." + d));
}

export function customDomainProblem(host: string | null): string | null {
  if (!host) return "Please write a domain like mybusiness.com (no https:// and no /).";
  if (isOurDomain(host)) return "This is a BlueField address. Use the free BlueField name option instead.";
  return null;
}

// bare ↔ www: الاسمين اللي ممكن نلاقي بيهم الدومين في الجدول
export function hostVariants(host: string): string[] {
  return host.startsWith("www.") ? [host, host.slice(4)] : [host, "www." + host];
}

// لو الـ host = <sub>.<root> نرجّع الـ sub
export function subdomainFromHost(host: string, root = rootDomain()): string | null {
  if (!host.endsWith("." + root)) return null;
  const sub = host.slice(0, -(root.length + 1));
  if (!sub || sub.includes(".")) return null;
  return subdomainProblem(sub) ? null : sub;
}

// ===== فحص الـ DNS (الـ resolver بيتحقن عشان الاختبارات) =====
export interface DnsResolver {
  resolveCname(host: string): Promise<string[]>;
  resolve4(host: string): Promise<string[]>;
}

export type DnsCheck = { ok: true; via: string } | { ok: false; error: string };

const clean = (h: string) => h.toLowerCase().replace(/\.$/, "");

async function safe(p: Promise<string[]>): Promise<string[]> {
  try {
    return await p;
  } catch {
    return [];
  }
}

// الدومين صح لو: CNAME للدومين أو www بيشاور على الهدف، أو الـ A records نفس A records بتاعة الهدف
export async function checkDomainDns(host: string, target: string, dns: DnsResolver): Promise<DnsCheck> {
  const t = clean(target);
  const names = host.startsWith("www.") ? [host] : [host, "www." + host];
  for (const n of names) {
    const c = (await safe(dns.resolveCname(n))).map(clean);
    if (c.includes(t)) return { ok: true, via: `CNAME ${n}` };
  }
  const targetIps = new Set(await safe(dns.resolve4(t)));
  if (targetIps.size) {
    for (const n of names) {
      const ips = await safe(dns.resolve4(n));
      if (ips.length && ips.every((ip) => targetIps.has(ip))) return { ok: true, via: `A ${n}` };
    }
  }
  return { ok: false, error: `We couldn't find a CNAME record pointing to ${t} yet. DNS changes can take up to a few hours.` };
}

// resolver حقيقي بمهلة 5 ثواني
export async function realResolver(timeoutMs = 5000): Promise<DnsResolver> {
  const { Resolver } = await import("dns/promises");
  const r = new Resolver({ timeout: timeoutMs, tries: 1 });
  const withTimeout = <T,>(p: Promise<T>) =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs))]);
  return {
    resolveCname: (h) => withTimeout(r.resolveCname(h)),
    resolve4: (h) => withTimeout(r.resolve4(h)),
  };
}
