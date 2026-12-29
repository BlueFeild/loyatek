import { describe, expect, it } from "vitest";
import { loginTemplateRefused } from "../modules/wa-login/wa-login.gateway";

describe("code template refused by Meta", () => {
  it("says the account isn't allowed to send codes, and keeps Meta's words", () => {
    const e = loginTemplateRefused({ message: "Application does not have permission for this action", code: 10, error_subcode: 2388185, error_user_msg: "This WhatsApp Business account does not have permission to create message template" });
    expect(e.code).toBe("WA_CODES_NOT_ALLOWED");
    expect(e.details?.metaReason).toMatch(/does not have permission to create/);
  });
  it("shows Meta's own reason for anything else", () => {
    const e = loginTemplateRefused({ message: "Invalid parameter", code: 100, error_user_msg: "Name already used" });
    expect(e.code).toBe("WA_TEMPLATE_REFUSED");
    expect(e.message).toBe("Name already used");
  });
});
