import { describe, expect, it } from "vitest";
import { referenceId } from "../modules/ai/ai-asset.repository";
import type { PhotoStore, UploadedPhoto } from "../modules/ai/photo-library.repository";
import { PhotoLibraryService } from "../modules/ai/photo-library.service";

class MemoryPhotos implements PhotoStore {
  rows: (UploadedPhoto & { tenantId: string })[] = [];
  async list(t: string, q: { q?: string; skip: number; take: number }) {
    return this.rows.filter((r) => r.tenantId === t && (!q.q || (r.name ?? "").toLowerCase().includes(q.q.toLowerCase()))).reverse().slice(q.skip, q.skip + q.take);
  }
  async count(t: string) { return this.rows.filter((r) => r.tenantId === t).length; }
  async has(t: string, id: string) { return this.rows.some((r) => r.tenantId === t && r.id === id); }
  async keep(t: string, p: { id: string; name: string; mimeType: string; data: Buffer }) {
    this.rows = this.rows.filter((r) => r.id !== p.id);
    this.rows.push({ id: p.id, tenantId: t, name: p.name, mimeType: p.mimeType, size: p.data.length, createdAt: new Date() });
  }
  async remove(t: string, id: string) { const n = this.rows.length; this.rows = this.rows.filter((r) => !(r.tenantId === t && r.id === id)); return this.rows.length < n; }
}
const jpg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 1, 2, 3]);
const q = (name: string) => ({ mimeType: "image/jpeg" as const, name });

describe("uploaded photos library", () => {
  it("keeps a photo once, with the same id the design uses", async () => {
    const svc = new PhotoLibraryService(new MemoryPhotos());
    const a = await svc.add("a", q("Shams.jpg"), jpg(1));
    expect(a.id).toBe(referenceId("a", jpg(1).toString("base64")));
    await svc.add("a", q("Shams.jpg"), jpg(1));
    await svc.add("a", q("Nafas.jpg"), jpg(2));
    expect(await svc.list("a", { skip: 0 })).toMatchObject({ total: 2, more: false, items: [{ name: "Nafas.jpg" }, { name: "Shams.jpg" }] });
    expect((await svc.list("a", { q: "shams", skip: 0 })).items).toHaveLength(1);
  });
  it("is private to the company", async () => {
    const svc = new PhotoLibraryService(new MemoryPhotos());
    const a = await svc.add("a", q("x"), jpg(1));
    expect((await svc.list("b", { skip: 0 })).items).toEqual([]);
    await expect(svc.remove("b", a.id)).rejects.toThrow("Photo not found");
    expect(await svc.remove("a", a.id)).toEqual({ deleted: true });
  });
  it("stops at the limit but still accepts a photo that is already there", async () => {
    const svc = new PhotoLibraryService(new MemoryPhotos(), 2);
    await svc.add("a", q("1"), jpg(1));
    await svc.add("a", q("2"), jpg(2));
    await expect(svc.add("a", q("3"), jpg(3))).rejects.toMatchObject({ code: "PHOTO_LIBRARY_FULL" });
    await expect(svc.add("a", q("1"), jpg(1))).resolves.toBeTruthy();
  });
  it("refuses a file that isn't a picture", async () => {
    await expect(new PhotoLibraryService(new MemoryPhotos()).add("a", q("x"), Buffer.from("<html>"))).rejects.toThrow("doesn't look like");
  });
});
