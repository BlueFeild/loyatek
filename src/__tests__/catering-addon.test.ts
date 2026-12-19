import { describe, it, expect } from "vitest";
import { addonProblem } from "../utils/modules";

const base = { subscribedModules: [] as string[], moduleExpirations: {} as Record<string, string>, trialExpiresAt: null };
const future = new Date(Date.now() + 10 * 864e5).toISOString();
const past = new Date(Date.now() - 10 * 864e5).toISOString();

describe("catering is an add-on of the menu", () => {
  it("refuses catering alone", () => {
    expect(addonProblem(base, ["catering"])?.code).toBe("ADDON_NEEDS_BASE");
  });
  it("accepts catering with the menu in the same order", () => {
    expect(addonProblem(base, ["catalog", "catering"])).toBeNull();
  });
  it("accepts catering when the menu is already active", () => {
    expect(addonProblem({ ...base, subscribedModules: ["catalog"], moduleExpirations: { catalog: future } }, ["catering"])).toBeNull();
  });
  it("refuses when the menu expired, and ignores the trial", () => {
    expect(addonProblem({ ...base, subscribedModules: ["catalog"], moduleExpirations: { catalog: past } }, ["catering"])).not.toBeNull();
    expect(addonProblem({ ...base, trialExpiresAt: new Date(Date.now() + 864e5) }, ["catering"])).not.toBeNull();
  });
  it("platform owner and other modules are not affected", () => {
    expect(addonProblem({ ...base, isPlatformOwner: true }, ["catering"])).toBeNull();
    expect(addonProblem(base, ["store", "sms"])).toBeNull();
  });
});
