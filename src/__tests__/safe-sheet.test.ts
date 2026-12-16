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
  it("exactly the maximum (header + 20,000 rows) is accepted", async () => {
    const csv = Buffer.from("Phone\n" + Array.from({ length: SHEET_LIMITS.maxRows }, (_, i) => 97450000000 + i).join("\n"));
    expect((await readSheet(csv.toString("base64")))!.rows).toHaveLength(SHEET_LIMITS.maxRows);
  });
});
