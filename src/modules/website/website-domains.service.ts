import { Prisma } from "@prisma/client";
import { prisma } from "../../config/db";
import { AppError } from "../../core/errors";
import { SlidingWindowLimiter } from "../../utils/rate-limit";
import {
  checkDomainDns,
  cnameTarget,
  customDomainProblem,
  hostVariants,
  normalizeHost,
  realResolver,
  rootDomain,
  subdomainFromHost,
  subdomainProblem,
  type DnsResolver,
} from "./website-domains";

// دومينات الموقع التعريفي - كل استعلام مربوط بـ tenantId
type Row = Awaited<ReturnType<typeof prisma.websiteDomain.findUnique>>;

function view(row: Row) {
  const root = rootDomain();
  return {
    rootDomain: root,
    cnameTarget: cnameTarget(),
    subdomain: row?.subdomain ?? null,
    subdomainUrl: row?.subdomain ? `https://${row.subdomain}.${root}` : null,
    customDomain: row?.customDomain ?? null,
    customStatus: row?.customDomain ? row.customStatus : null,
    customCheckedAt: row?.customCheckedAt ?? null,
    customVerifiedAt: row?.customVerifiedAt ?? null,
    customError: row?.customError ?? null,
  };
}

function isUniqueClash(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

const checkLimiter = new SlidingWindowLimiter(10, 3600_000);
const hostCache = new Map<string, { slug: string | null; at: number }>();
const HOST_CACHE_MS = 60_000;

export class WebsiteDomainService {
  constructor(private readonly resolver: () => Promise<DnsResolver> = () => realResolver()) {}

  async get(tenantId: string) {
    return view(await prisma.websiteDomain.findUnique({ where: { tenantId } }));
  }

  async setSubdomain(tenantId: string, input: string | null) {
    let sub: string | null = null;
    if (input !== null) {
      sub = input.trim().toLowerCase();
      const p = subdomainProblem(sub);
      if (p) throw new AppError(400, "BAD_SUBDOMAIN", p);
    }
    try {
      const row = await prisma.websiteDomain.upsert({
        where: { tenantId },
        create: { tenantId, subdomain: sub },
        update: { subdomain: sub },
      });
      hostCache.clear();
      return view(row);
    } catch (e) {
      if (isUniqueClash(e)) throw new AppError(409, "SUBDOMAIN_TAKEN", "This name is already taken. Please try another one.");
      throw e;
    }
  }

  async subdomainAvailable(tenantId: string, input: string) {
    const sub = input.trim().toLowerCase();
    const problem = subdomainProblem(sub);
    if (problem) return { available: false, reason: problem };
    const other = await prisma.websiteDomain.findFirst({ where: { subdomain: sub, NOT: { tenantId } }, select: { id: true } });
    return other ? { available: false, reason: "This name is already taken." } : { available: true };
  }

  async setCustom(tenantId: string, input: string | null) {
    let host: string | null = null;
    if (input !== null) {
      host = normalizeHost(input);
      const p = customDomainProblem(host);
      if (p) throw new AppError(400, "BAD_DOMAIN", p);
      // نخزّن الدومين من غير www (الاتنين بيشتغلوا)
      if (host!.startsWith("www.")) host = host!.slice(4);
      const clash = await prisma.websiteDomain.findFirst({
        where: { customDomain: { in: hostVariants(host!) }, NOT: { tenantId } },
        select: { id: true },
      });
      if (clash) throw new AppError(409, "DOMAIN_TAKEN", "This domain is already connected to another BlueField website.");
    }
    const data = { customDomain: host, customStatus: "PENDING", customCheckedAt: null, customVerifiedAt: null, customError: null };
    try {
      const row = await prisma.websiteDomain.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
      hostCache.clear();
      return view(row);
    } catch (e) {
      if (isUniqueClash(e)) throw new AppError(409, "DOMAIN_TAKEN", "This domain is already connected to another BlueField website.");
      throw e;
    }
  }

  async checkCustom(tenantId: string) {
    const row = await prisma.websiteDomain.findUnique({ where: { tenantId } });
    if (!row?.customDomain) throw new AppError(400, "NO_DOMAIN", "Add your domain first.");
    if (checkLimiter.hit(tenantId)) throw new AppError(429, "RATE_LIMITED", "Too many checks — please wait a while and try again.");
    const result = await checkDomainDns(row.customDomain, cnameTarget(), await this.resolver());
    const now = new Date();
    const updated = await prisma.websiteDomain.update({
      where: { tenantId },
      data: result.ok
        ? { customStatus: "ACTIVE", customCheckedAt: now, customVerifiedAt: row.customVerifiedAt ?? now, customError: null }
        : { customStatus: "FAILED", customCheckedAt: now, customError: result.error },
    });
    hostCache.clear();
    return view(updated);
  }

  // بيرجّع slug الشركة لو الـ host بتاعها، وإلا null
  async slugForHost(rawHost: string): Promise<string | null> {
    const host = normalizeHost(rawHost);
    if (!host) return null;
    const hit = hostCache.get(host);
    if (hit && Date.now() - hit.at < HOST_CACHE_MS) return hit.slug;
    let tenantId: string | null = null;
    const sub = subdomainFromHost(host);
    if (sub) {
      tenantId = (await prisma.websiteDomain.findUnique({ where: { subdomain: sub }, select: { tenantId: true } }))?.tenantId ?? null;
    } else {
      const row = await prisma.websiteDomain.findFirst({
        where: { customDomain: { in: hostVariants(host) }, customStatus: "ACTIVE" },
        select: { tenantId: true },
      });
      tenantId = row?.tenantId ?? null;
    }
    const slug = tenantId ? (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } }))?.slug ?? null : null;
    if (hostCache.size > 5000) hostCache.clear();
    hostCache.set(host, { slug, at: Date.now() });
    return slug;
  }
}
