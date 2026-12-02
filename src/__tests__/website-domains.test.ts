import { describe, expect, it } from "vitest";
import {
  checkDomainDns,
  customDomainProblem,
  hostVariants,
  normalizeHost,
  subdomainFromHost,
  subdomainProblem,
  type DnsResolver,
} from "../modules/website/website-domains";

function fake(cnames: Record<string, string[]>, a: Record<string, string[]>): DnsResolver {
  return {
    resolveCname: async (h) => { if (cnames[h]) return cnames[h]; throw new Error("ENODATA"); },
    resolve4: async (h) => { if (a[h]) return a[h]; throw new Error("ENOTFOUND"); },
  };
}

describe("website domains", () => {
  it("normalizes hosts", () => {
    expect(normalizeHost("https://WWW.Example.com:443/a?b")).toBe("www.example.com");
    expect(normalizeHost("example.com.")).toBe("example.com");
    expect(normalizeHost("localhost")).toBeNull();
    expect(normalizeHost("1.2.3.4")).toBeNull();
    expect(normalizeHost("bad_host.com")).toBeNull();
    expect(normalizeHost("user@example.com")).toBeNull();
  });

  it("checks subdomain rules", () => {
    expect(subdomainProblem("my-clinic")).toBeNull();
    expect(subdomainProblem("ab")).not.toBeNull();
    expect(subdomainProblem("-abc")).not.toBeNull();
    expect(subdomainProblem("a--b")).not.toBeNull();
    expect(subdomainProblem("www")).not.toBeNull();
    expect(subdomainProblem("Abc")).not.toBeNull();
  });

  it("refuses our own domains", () => {
    expect(customDomainProblem("blue-field.co")).not.toBeNull();
    expect(customDomainProblem("x.blue-field.co")).not.toBeNull();
    expect(customDomainProblem("myclinic.com")).toBeNull();
    expect(customDomainProblem(null)).not.toBeNull();
  });

  it("maps hosts", () => {
    expect(hostVariants("a.com")).toEqual(["a.com", "www.a.com"]);
    expect(hostVariants("www.a.com")).toEqual(["www.a.com", "a.com"]);
    expect(subdomainFromHost("clinic.blue-field.co", "blue-field.co")).toBe("clinic");
    expect(subdomainFromHost("a.b.blue-field.co", "blue-field.co")).toBeNull();
    expect(subdomainFromHost("www.blue-field.co", "blue-field.co")).toBeNull();
  });

  it("decides DNS", async () => {
    const t = "sites.blue-field.co";
    expect((await checkDomainDns("a.com", t, fake({ "www.a.com": ["Sites.Blue-Field.co."] }, {}))).ok).toBe(true);
    expect((await checkDomainDns("a.com", t, fake({}, { [t]: ["1.1.1.1"], "a.com": ["1.1.1.1"] }))).ok).toBe(true);
    expect((await checkDomainDns("a.com", t, fake({}, { [t]: ["1.1.1.1"], "a.com": ["9.9.9.9"] }))).ok).toBe(false);
    expect((await checkDomainDns("a.com", t, fake({ "a.com": ["other.com"] }, {}))).ok).toBe(false);
  });
});
