// تغليف الكارت كملف .pkpass موقّع (zip فيه pass.json + manifest.json + signature + الصور).
// ورا interface عشان الاختبارات تستخدم Fake من غير شهادات.
import { PKPass } from "passkit-generator";
import type { AppleWalletConfig } from "./apple-wallet.config";
import type { ApplePassContent } from "./apple-pass.builder";

export type PassImages = { "icon.png": Buffer; "icon@2x.png"?: Buffer; "logo.png"?: Buffer; "logo@2x.png"?: Buffer; "logo@3x.png"?: Buffer; "strip.png"?: Buffer; "strip@2x.png"?: Buffer; "strip@3x.png"?: Buffer };

export interface PassPackager {
  pack(content: ApplePassContent, images: PassImages): Promise<Buffer>;
}

export class PasskitPackager implements PassPackager {
  constructor(private readonly cfg: AppleWalletConfig) {}

  async pack(content: ApplePassContent, images: PassImages): Promise<Buffer> {
    const buffers: Record<string, Buffer> = { "pass.json": Buffer.from(JSON.stringify({ ...content.props, storeCard: {} })) };
    for (const [k, v] of Object.entries(images)) if (v) buffers[k] = v;
    const pass = new PKPass(buffers, {
      wwdr: this.cfg.wwdrPem,
      signerCert: this.cfg.certPem,
      signerKey: this.cfg.keyPem,
      signerKeyPassphrase: this.cfg.keyPassphrase,
    });
    pass.type = "storeCard";
    pass.headerFields.push(...(content.headerFields as any));
    pass.primaryFields.push(...(content.primaryFields as any));
    pass.secondaryFields.push(...(content.secondaryFields as any));
    pass.auxiliaryFields.push(...(content.auxiliaryFields as any));
    pass.backFields.push(...(content.backFields as any));
    pass.setBarcodes(content.barcode as any);
    return pass.getAsBuffer();
  }
}

// للاختبارات: بيرجّع الـ JSON نفسه (مش zip)
export class FakePackager implements PassPackager {
  packed: ApplePassContent[] = [];
  images: PassImages[] = [];
  async pack(content: ApplePassContent, images: PassImages): Promise<Buffer> {
    this.images.push(images);
    this.packed.push(content);
    return Buffer.from(JSON.stringify(content));
  }
}
