import { describe, expect, it } from "vitest";
import { playableMime, sniffPropertyVideo } from "./property-video";

const box = (type: string, brand = "isom") => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(type + brand, "latin1"), Buffer.alloc(16)]);

describe("property video sniffing", () => {
  it("knows MP4, MOV and WebM from the first bytes", () => {
    expect(sniffPropertyVideo(box("ftyp"))).toBe("video/mp4");
    expect(sniffPropertyVideo(box("ftyp", "qt  "))).toBe("video/quicktime");
    expect(sniffPropertyVideo(box("moov"))).toBe("video/quicktime");
    expect(sniffPropertyVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("video/webm");
  });
  it("refuses other files", () => {
    expect(sniffPropertyVideo(Buffer.from("\x89PNG\r\n\x1a\n0000", "latin1"))).toBeNull();
    expect(sniffPropertyVideo(Buffer.from("hi"))).toBeNull();
  });
  it("serves MOV as mp4 so browsers play it", () => {
    expect(playableMime("video/quicktime")).toBe("video/mp4");
    expect(playableMime("video/webm")).toBe("video/webm");
  });
});
