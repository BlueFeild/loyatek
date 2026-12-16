import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { readSheet, SHEET_LIMITS } from "../modules/whatsapp/safe-sheet";

const book = (rows: unknown[][], edit?: (ws: XLSX.WorkSheet) => void, type: "xlsx" | "csv" = "xlsx") => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  edit?.(ws);
  XLSX.utils.book_append_sheet(wb, ws, "S");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: type }));
};

describe("reading merchant Excel files safely (OPS-R-07)", () => {
  it("a crafted file can't change Object.prototype of the server", async () => {
    const CFB = (XLSX as any).CFB;
    const zip = CFB.read(book([["phone"], ["97455551234"]], (ws) => (ws.A1.c = [{ a: "x", t: "hello" }] as any)), { type: "buffer" });
    let crafted = false;
    for (const f of zip.FileIndex) {
      if (!/comments/.test(f.name)) continue;
      const s = Buffer.from(f.content).toString().replace('ref="A1"', 'ref="__proto__"');
      crafted = s.includes("__proto__");
      f.content = Buffer.from(s);
      f.size = f.content.length;
    }
    expect(crafted).toBe(true);
    const evil = Buffer.from(CFB.write(zip, { fileType: "zip", type: "buffer" }));
    await readSheet(evil.toString("base64"));
    expect(({} as any).c).toBeUndefined();
  });
  it("normal files still work: Arabic headers, csv", async () => {
    const a = await readSheet(book([["الاسم", "رقم الجوال"], ["عمر", "97455550001"]]).toString("base64"));
    expect(a!.rows).toEqual([{ الاسم: "عمر", "رقم الجوال": "97455550001" }]);
    const c = await readSheet(Buffer.from("Phone,Name\n97455550002,Mona\n").toString("base64"));
    expect(c!.grid[1]).toEqual([97455550002, "Mona"]);
  });
  it("too many rows / too big → clear message, and the server isn't blocked meanwhile", async () => {
    const csv = Buffer.from("Phone\n" + Array.from({ length: SHEET_LIMITS.maxRows + 50 }, (_, i) => 97450000000 + i).join("\n"));
    let ticks = 0;
    const t = setInterval(() => ticks++, 5);
    await expect(readSheet(csv.toString("base64"))).rejects.toThrow(/too many rows/);
    clearInterval(t);
    expect(ticks).toBeGreaterThan(3);
    const started = Date.now();
    await expect(readSheet(Buffer.alloc(SHEET_LIMITS.maxFileBytes + 1).toString("base64"))).rejects.toThrow(/5 MB/);
    expect(Date.now() - started).toBeLessThan(500);
  });
  // D4: ملف صغير بيتفك لمئات الميجات
  const zipOf = (content: Buffer) => {
    const CFB = (XLSX as any).CFB;
    const zip = CFB.read(book([["phone"], ["1"]]), { type: "buffer" });
    CFB.utils.cfb_add(zip, "/xl/media/big.bin", content);
    return Buffer.from(CFB.write(zip, { fileType: "zip", type: "buffer", compression: true }));
  };
  it("a small file that unpacks to 200 MB is refused, even when its sizes lie, without eating the memory", async () => {
    const bomb = zipOf(Buffer.alloc(200 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(SHEET_LIMITS.maxFileBytes);
    const lying = Buffer.from(bomb);
    for (let i = 0; i < lying.length - 4; i++) {
      const sig = lying.readUInt32LE(i);
      if (sig === 0x04034b50 && lying.readUInt32LE(i + 22) > 1e8) lying.writeUInt32LE(10, i + 22);
      if (sig === 0x02014b50 && lying.readUInt32LE(i + 24) > 1e8) lying.writeUInt32LE(10, i + 24);
    }
    expect(lying.equals(bomb)).toBe(false);
    let peak = 0;
    const before = process.memoryUsage().rss;
    const t = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
    await expect(readSheet(bomb.toString("base64"))).rejects.toThrow(/unpacked/);
    await expect(readSheet(lying.toString("base64"))).rejects.toThrow(/unpacked/);
    clearInterval(t);
    expect(peak - before).toBeLessThan(170 * 1024 * 1024);
  }, 30_000);
  it("a compressed file under the limit still works", async () => {
    expect((await readSheet(zipOf(Buffer.alloc(20 * 1024 * 1024)).toString("base64")))!.rows).toEqual([{ phone: "1" }]);
  });
  it("exactly the maximum (header + 20,000 rows) is accepted", async () => {
    const csv = Buffer.from("Phone\n" + Array.from({ length: SHEET_LIMITS.maxRows }, (_, i) => 97450000000 + i).join("\n"));
    expect((await readSheet(csv.toString("base64")))!.rows).toHaveLength(SHEET_LIMITS.maxRows);
  });
});
