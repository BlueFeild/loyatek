import { describe, expect, it } from "vitest";
import { skipcashKeysProblem, skipcashKeysSchema } from "../modules/payments/skipcash-keys.schema";
import { decryptToken, encryptToken } from "../modules/social/token-crypto";

process.env.SOCIAL_TOKEN_KEY ??= "test-only-key-for-encryption-1234567890";

const good = { clientId: "a".repeat(36), keyId: "b".repeat(36), secretKey: "s".repeat(1600), webhookKey: "w".repeat(36) };

describe("SkipCash merchant keys", () => {
  it("accepts a long secret key and keeps it whole", () => {
    const r = skipcashKeysSchema.parse({ ...good, secretKey: ` ${good.secretKey}\n` });
    expect(decryptToken(encryptToken(r.secretKey))).toBe(good.secretKey);
  });
  it("names the bad field without showing its value", () => {
    const r = skipcashKeysSchema.safeParse({ ...good, webhookKey: "short" });
    const text = r.success ? "" : skipcashKeysProblem(r.error);
    expect(text).toContain("Webhook Key");
    expect(text).not.toContain("short");
    expect(text).not.toContain("Secret Key");
  });
});
