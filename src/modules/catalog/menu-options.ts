// اختيارات الصنف (الحجم / السكر / الإضافات) - 2026-12-01
// كل صنف ممكن يبقى له مجموعات: "one" = يختار واحدة (الحجم)، "many" = يختار أكتر من واحدة (الإضافات).
// سعر كل اختيار بالدولار وبيتضاف على سعر الصنف. السيرفر بس هو اللي بيحسب (السعر من الداتابيز، مش من العميل).
import { z } from "zod";

export const MAX_OPTION_GROUPS = 6;
export const MAX_OPTION_CHOICES = 12;

const idField = z.string().regex(/^[A-Za-z0-9_-]{1,24}$/, "Bad option id");

export const optionChoiceSchema = z.object({
  id: idField,
  name: z.string().trim().min(1, "Write the choice name").max(40),
  // زيادة السعر بالدولار (0 = من غير زيادة)
  price: z.number().min(0).max(100000).default(0),
});

export const optionGroupSchema = z
  .object({
    id: idField,
    name: z.string().trim().min(1, "Write the group name").max(40),
    type: z.enum(["one", "many"]),
    // one + required = لازم يختار (زي الحجم). many + required = لازم يختار واحدة على الأقل
    required: z.boolean().default(false),
    // many بس: أقصى عدد (null = من غير حد)
    max: z.number().int().min(1).max(MAX_OPTION_CHOICES).nullable().optional(),
    choices: z.array(optionChoiceSchema).min(1, "Add at least one choice").max(MAX_OPTION_CHOICES),
  })
  .refine((g) => new Set(g.choices.map((c) => c.id)).size === g.choices.length, { message: "Two choices have the same id" });

export const optionGroupsSchema = z
  .array(optionGroupSchema)
  .max(MAX_OPTION_GROUPS)
  .refine((gs) => new Set(gs.map((g) => g.id)).size === gs.length, { message: "Two option groups have the same id" });

export type OptionGroup = z.infer<typeof optionGroupSchema>;

// اللي العميل اختاره: لكل مجموعة الاختيارات
export const pickedOptionsSchema = z.array(z.object({ groupId: idField, choiceIds: z.array(idField).max(MAX_OPTION_CHOICES) })).max(MAX_OPTION_GROUPS);
export type PickedOptions = z.infer<typeof pickedOptionsSchema>;

// اللي بيتخزن في سطر الطلب (نسخة وقت الطلب: الأسماء والأسعار)
export interface ChosenOption {
  group: string;
  choice: string;
  price: number;
}

export class MenuOptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MenuOptionError";
  }
}

// الاختيارات المتخزنة في الصنف (JSON) → مجموعات سليمة (أي حاجة بايظة = من غير اختيارات)
export function readOptionGroups(raw: unknown): OptionGroup[] {
  if (!raw) return [];
  const parsed = optionGroupsSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

// بيتحقق من اختيار العميل ويرجّع السطور + الزيادة على السعر
export function resolveOptions(itemName: string, groups: OptionGroup[], picked: PickedOptions | undefined): { chosen: ChosenOption[]; extraUsd: number } {
  const byGroup = new Map((picked ?? []).map((p) => [p.groupId, p.choiceIds]));
  for (const id of byGroup.keys()) {
    if (!groups.some((g) => g.id === id)) throw new MenuOptionError(`Some choices for ${itemName} aren't available anymore. Please add it again.`);
  }
  const chosen: ChosenOption[] = [];
  let extra = 0;
  for (const g of groups) {
    const ids = [...new Set(byGroup.get(g.id) ?? [])];
    if (g.required && ids.length === 0) throw new MenuOptionError(`Please choose ${g.name} for ${itemName}.`);
    if (g.type === "one" && ids.length > 1) throw new MenuOptionError(`Choose only one ${g.name} for ${itemName}.`);
    if (g.type === "many" && g.max && ids.length > g.max) throw new MenuOptionError(`Choose up to ${g.max} for ${g.name} (${itemName}).`);
    for (const id of ids) {
      const c = g.choices.find((x) => x.id === id);
      if (!c) throw new MenuOptionError(`Some choices for ${itemName} aren't available anymore. Please add it again.`);
      chosen.push({ group: g.name, choice: c.name, price: c.price });
      extra += c.price;
    }
  }
  return { chosen, extraUsd: Math.round(extra * 1e6) / 1e6 };
}

// "Large · Oat milk, Extra shot" للمطبخ والرسايل
export function optionsText(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return "";
  const groups = new Map<string, string[]>();
  for (const o of raw as ChosenOption[]) {
    if (!o || typeof o.choice !== "string") continue;
    const k = typeof o.group === "string" ? o.group : "";
    groups.set(k, [...(groups.get(k) ?? []), o.choice]);
  }
  return [...groups.values()].map((l) => l.join(", ")).join(" · ");
}
