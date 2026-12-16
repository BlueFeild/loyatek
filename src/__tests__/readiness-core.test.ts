import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import http from "http";

vi.mock("../config/db", () => ({ prisma: {} }));
import "../utils/zod-guard";
import { jsonLimitFor } from "../middleware/json-body";
import { devOrigins } from "../utils/dev-origins";
import { linkSecret } from "../utils/link-secret";
import { publicBookingSettings, publicMenuSettings } from "../utils/public-settings";
import { databaseReady } from "../utils/readiness";
import { timedFetch } from "../utils/timed-fetch";
import { envWarnings } from "../config/env-check";
import { WaLoginService } from "../modules/wa-login/wa-login.service";
import { isOfferedStart } from "../modules/booking/slot-times";
import { catalogOf, ticketsSummary } from "../modules/seats/seat-catalog";

afterEach(() => vi.unstubAllEnvs());

describe("OPS-R-01: oversized arrays are refused at once", () => {
  it("1,000,000 bad items → one issue, quickly; normal arrays unchanged", () => {
    const schema = z.object({ items: z.array(z.object({ id: z.string().uuid() })).min(1).max(50) });
    const bad = { items: new Array(1_000_000).fill(0) };
    const t = Date.now();
    const r = schema.safeParse(bad);
    expect(Date.now() - t).toBeLessThan(200);
    expect(r.success ? 0 : r.error.issues).toHaveLength(1);
    expect(schema.safeParse({ items: [] }).success).toBe(false);
    expect(schema.safeParse({ items: [{ id: "7f1c5a52-6a43-4a43-9d39-0c0e7a0f7a11" }] }).success).toBe(true);
    expect(z.array(z.string()).max(2, "Too many").safeParse(["a", "b", "c"]).error!.issues[0].message).toBe("Too many");
  });
  it("body size depends on the path", () => {
    expect(jsonLimitFor("POST", "/api/public/menu/x/orders")).toBe("public");
    expect(jsonLimitFor("POST", "/API/Public/menu/x/orders")).toBe("public");
    expect(jsonLimitFor("POST", "/api/auth/login")).toBe("public");
    expect(jsonLimitFor("POST", "/api/public/whatsapp/platform-webhook")).toBe("webhook");
    expect(jsonLimitFor("PATCH", "/api/catalog/settings")).toBe("app");
    expect(jsonLimitFor("POST", "/api/linktree/links/file")).toBe("big");
  });
});

describe("SEC-R-12 / 13 / 15 / 17", () => {
  it("localhost origins only outside production", () => {
    expect(devOrigins({ NODE_ENV: "production" } as never)).toEqual([]);
    expect(devOrigins({ RAILWAY_ENVIRONMENT: "x" } as never)).toEqual([]);
    expect(devOrigins({} as never)).toContain("http://localhost:5173");
  });
  it("samePhone: another country with the same last digits is not the same person", () => {
    expect(WaLoginService.samePhone("97455551234", "+97155551234")).toBe(false);
    expect(WaLoginService.samePhone("97455551234", "+974 5555 1234")).toBe(true);
    expect(WaLoginService.samePhone("97455551234", "0097455551234")).toBe(true);
    expect(WaLoginService.samePhone("97455551234", "55551234")).toBe(true);
    expect(WaLoginService.samePhone("201012345678", "01012345678")).toBe(true);
    expect(WaLoginService.samePhone("97455551234", "")).toBe(false);
  });
  it("link secrets: no built-in value in production, existing values unchanged", () => {
    vi.stubEnv("JWT_ACCESS_SECRET", "main");
    vi.stubEnv("X_SECRET", "");
    expect(linkSecret("dev", "X_SECRET")).toBe("main");
    vi.stubEnv("X_SECRET", "own");
    expect(linkSecret("dev", "X_SECRET")).toBe("own");
    vi.stubEnv("X_SECRET", "");
    vi.stubEnv("JWT_ACCESS_SECRET", "");
    expect(linkSecret("dev", "X_SECRET")).toBe("dev");
    vi.stubEnv("NODE_ENV", "production");
    expect(() => linkSecret("dev", "X_SECRET")).toThrow(/JWT_ACCESS_SECRET/);
  });
  it("public settings never carry merchant contacts or a column nobody listed", () => {
    const row = { id: "1", brandName: "B", merchantWhatsapp: "1", merchantEmail: "a@b.c", waTemplate: "x", orderSeq: 5, posLink: "p", newColumn: 1 } as never;
    for (const out of [publicBookingSettings(row), publicMenuSettings(row)]) expect(Object.keys(out).sort()).toEqual(["brandName", "id"]);
  });
});

describe("OPS-R-11 / PRD-R-11 / OPS-R-18", () => {
  it("readiness: ok, failing and hanging database", async () => {
    expect(await databaseReady(50, async () => 1, 10_000)).toBe(true);
    expect(await databaseReady(50, async () => Promise.reject(new Error("down")), 20_000)).toBe(false);
    expect(await databaseReady(30, () => new Promise(() => undefined), 30_000)).toBe(false);
  });
  it("timedFetch gives up on a server that never answers", async () => {
    const server = http.createServer(() => undefined);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const t = Date.now();
    await expect(timedFetch(url, {}, 100)).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(2000);
    server.closeAllConnections();
    server.close();
  });
  it("env warnings: names only, nothing locally, nothing when complete", () => {
    expect(envWarnings({})).toEqual([]);
    const w = envWarnings({ NODE_ENV: "production", META_GRAPH_BASE_URL: "http://secret-value", AI_PROVIDER: "fake" }).join("\n");
    for (const n of ["FRONTEND_BASE_URL", "PUBLIC_API_BASE_URL", "RESEND_API_KEY", "META_APP_SECRET", "META_GRAPH_BASE_URL", "AI_PROVIDER"]) expect(w).toContain(n);
    expect(w).not.toContain("secret-value");
    expect(envWarnings({ NODE_ENV: "production", FRONTEND_BASE_URL: "https://a.b", PUBLIC_API_BASE_URL: "https://c.d", RESEND_API_KEY: "x", EMAIL_FROM: "x", META_APP_SECRET: "x", SOCIAL_TOKEN_KEY: "x" })).toEqual([]);
  });
});

describe("PRD-R-03: the whole visit must fit", () => {
  const s = { openHour: 9, closeHour: 17, disabledHours: [13], slotDurationMin: 30 } as never;
  const day = "2026-12-21";
  it.each([
    [16, 30, 180, false], // بعد القفل
    [12, 0, 180, false], // فوق الاستراحة
    [14, 0, 180, true], // تخلص مع القفل بالظبط
    [12, 0, 60, true],
    [16, 30, 30, true],
    [16, 30, 0, true], // التاجر (من غير مدة) زي الأول
  ])("%i:%i for %i min → %s", (h, m, d, ok) => expect(isOfferedStart(s, day, h, m, d)).toBe(ok));
});

describe("PRD-R-17: ticket names in messages", () => {
  it("general admission shows types, seats show labels", () => {
    const types = [{ id: "vip", name: "VIP", priceUsd: 10, quantity: 50 }, { id: "std", name: "Regular", priceUsd: 5, quantity: 50 }];
    expect(ticketsSummary(catalogOf({ seating: "GENERAL", layout: null, ticketTypes: types }), ["GA.vip.14", "GA.vip.32"]).join(", ")).toBe("VIP ×2");
    expect(ticketsSummary(null, ["A-5", "A-6"]).join(", ")).toBe("A5, A6");
  });
});
