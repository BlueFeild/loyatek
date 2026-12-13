import { z } from "zod";
import type { ResolvedAttr, VariationAttrs } from "./store-catalog.logic";

// المقاسات والألوان: أكواد SKU تلقائية + دليل المقاسات (جدول قياسات بيتستخدم في أكتر من منتج)

// ======================= SKU =======================
// رمز قصير للقيمة: رمز التاجر، أو الحروف الإنجليزي/الأرقام من الاسم، أو رقم ترتيبها (الأسماء العربي)
export function codeOf(label: string, code: string | null | undefined, index: number): string {
  const own = (code ?? "").trim().toUpperCase();
  if (own) return own;
  const latin = label.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (latin) return latin.length <= 4 ? latin : latin.slice(0, 3);
  return String(index + 1).padStart(2, "0");
}

export function skuBase(p: { id: string; sku: string | null; slug: string | null }): string {
  if (p.sku?.trim()) return p.sku.trim().slice(0, 40);
  const fromSlug = (p.slug ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 16).replace(/-+$/, "");
  return fromSlug.length >= 2 ? fromSlug : `P${p.id.slice(0, 5).toUpperCase()}`;
}

// أكواد للاختيارات اللي ملهاش كود بس (المكتوب بإيد التاجر مايتلمسش) - ومفيش اتنين زي بعض في المنتج
export function missingSkus(base: string, resolved: ResolvedAttr[], variations: { id: string; attrs: VariationAttrs; sku: string | null }[]): { id: string; sku: string }[] {
  const vars = resolved.filter((a) => a.forVariations);
  // اللون قبل المقاس: ABY-BLK-M
  const ordered = [...vars].sort((a, b) => Number(b.display !== "button") - Number(a.display !== "button"));
  const taken = new Set(variations.map((v) => v.sku?.trim().toUpperCase()).filter((x): x is string => !!x));
  const out: { id: string; sku: string }[] = [];
  for (const v of variations) {
    if (v.sku?.trim()) continue;
    const parts = ordered.map((a) => {
      const i = a.options.findIndex((o) => o.id === v.attrs[a.key]);
      return i < 0 ? null : codeOf(a.options[i].label, a.options[i].code, i);
    });
    if (parts.some((x) => x == null)) continue;
    const want = [base, ...parts].join("-").slice(0, 55);
    let sku = want;
    for (let n = 2; taken.has(sku.toUpperCase()); n++) sku = `${want}-${n}`;
    taken.add(sku.toUpperCase());
    out.push({ id: v.id, sku });
  }
  return out;
}

// ======================= جدول المخزون =======================
// was = الرقم اللي التاجر كان شايفه: لو اتباع منه في نفس الوقت مانمسحش البيعة
const stockNumber = z.number().int().min(-1_000_000).max(1_000_000).nullable();
export const stockGridInput = z
  .object({ items: z.array(z.object({ id: z.string().uuid(), stock: stockNumber, was: stockNumber }).strict()).min(1).max(200) })
  .strict();

// ======================= دليل المقاسات =======================
export const MAX_SIZE_GUIDES = 30;
const opt = (n: number) => z.string().trim().max(n).nullable().optional().transform((v) => (v === undefined ? undefined : v || null));
const guideBase = z
  .object({
    name: z.string().trim().min(1, "Give the size guide a name").max(60),
    nameAr: opt(60),
    unit: z.enum(["cm", "in"]),
    columns: z.array(z.object({ name: z.string().trim().min(1, "Give every column a name (e.g. Length)").max(30), nameAr: opt(30) }).strict()).min(1, "Add at least one measurement").max(8),
    rows: z.array(z.object({ size: z.string().trim().min(1, "Every row needs a size").max(20), values: z.array(z.string().trim().max(15)).max(8) }).strict()).min(1, "Add at least one size").max(40),
    note: opt(400),
    noteAr: opt(400),
  })
  .strict();
export const sizeGuideInput = guideBase.superRefine((g, ctx) => {
  if (g.rows.some((r) => r.values.length !== g.columns.length)) ctx.addIssue({ code: "custom", path: ["rows"], message: "Every size needs one box per measurement" });
});
export type SizeGuideInput = z.infer<typeof sizeGuideInput>;

export interface SizeGuideRow {
  id: string;
  name: string;
  nameAr: string | null;
  unit: string;
  columns: unknown;
  rows: unknown;
  note: string | null;
  noteAr: string | null;
}
export function sizeGuideView(g: SizeGuideRow) {
  return {
    id: g.id,
    name: g.name,
    nameAr: g.nameAr,
    unit: g.unit === "in" ? ("in" as const) : ("cm" as const),
    columns: (Array.isArray(g.columns) ? g.columns : []) as { name: string; nameAr?: string | null }[],
    rows: (Array.isArray(g.rows) ? g.rows : []) as { size: string; values: string[] }[],
    note: g.note,
    noteAr: g.noteAr,
  };
}
