// إشعار APNs للكارت: طلب HTTP/2 فاضي ({}) لكل موبايل مسجّل - الموبايل بعدها بيطلب الكارت الجديد.
// بنفس شهادة الكارت (topic = Pass Type ID). أي فشل بيتسجل في اللوج بس.
import http2 from "node:http2";
import type { AppleWalletConfig } from "./apple-wallet.config";

export type PushResult = { ok: boolean; status: number; reason?: string };

export interface PassPusher {
  push(pushToken: string): Promise<PushResult>;
}

export class Http2ApnsPusher implements PassPusher {
  private session: http2.ClientHttp2Session | null = null;
  constructor(
    private readonly cfg: AppleWalletConfig,
    private readonly baseUrl = process.env.APPLE_APNS_URL || "https://api.push.apple.com"
  ) {}

  private connect() {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const s = http2.connect(this.baseUrl, {
      cert: this.cfg.certPem,
      key: this.cfg.keyPem,
      passphrase: this.cfg.keyPassphrase,
      // للاختبار المحلي بس (سيرفر APNs مزيف بشهادة ذاتية)
      rejectUnauthorized: process.env.APPLE_APNS_INSECURE === "1" ? false : true,
    });
    s.on("error", () => {});
    s.on("close", () => (this.session = null));
    // مانسيبش البرنامج مستني الاتصال ده لما السيرفر يقفل
    s.unref();
    this.session = s;
    return s;
  }

  push(pushToken: string): Promise<PushResult> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: PushResult) => { if (!done) { done = true; resolve(r); } };
      try {
        const req = this.connect().request({
          ":method": "POST",
          ":path": `/3/device/${encodeURIComponent(pushToken)}`,
          "apns-topic": this.cfg.passTypeId,
          "content-type": "application/json",
        });
        let status = 0;
        let body = "";
        req.setTimeout(10_000, () => { req.close(); finish({ ok: false, status: 0, reason: "timeout" }); });
        req.on("response", (h) => (status = Number(h[":status"] ?? 0)));
        req.setEncoding("utf8");
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          let reason: string | undefined;
          try { reason = body ? JSON.parse(body).reason : undefined; } catch { reason = body.slice(0, 100); }
          finish({ ok: status === 200, status, reason });
        });
        req.on("error", (e) => finish({ ok: false, status: 0, reason: e.message }));
        req.end("{}");
      } catch (e: any) {
        finish({ ok: false, status: 0, reason: e?.message ?? String(e) });
      }
    });
  }
}

export class FakePusher implements PassPusher {
  pushed: string[] = [];
  constructor(private readonly answer: (token: string) => PushResult = () => ({ ok: true, status: 200 })) {}
  async push(token: string) {
    this.pushed.push(token);
    return this.answer(token);
  }
}
