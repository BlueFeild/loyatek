import { afterEach, describe, expect, it, vi } from "vitest";
import { MetaAccountHealthGateway, buildAccountHealth, isAccessLost } from "../modules/whatsapp/account-health";

const LOST = { message: "Unsupported get request. Object with ID '257' does not exist, cannot be loaded due to missing permissions, or does not support this operation.", code: 100, error_subcode: 33 };

describe("Meta removed the access to the number", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("is a reconnect problem, not 'Meta isn't answering'", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ error: LOST }), { status: 400 }));
    vi.stubGlobal("fetch", f);
    const r = await new MetaAccountHealthGateway().fetchNode("t", "257", ["a", "b"]);
    expect(f).toHaveBeenCalledTimes(1);
    const h = buildAccountHealth(r, null, { now: new Date() });
    expect(h.reconnect).toMatch(/missing permissions/);
    expect(h.unreachable).toBeNull();
  });
  it("an unknown field is not lost access", () => {
    expect(isAccessLost({ code: 100, message: "(#100) Tried accessing nonexisting field (x)" })).toBe(false);
  });
});
