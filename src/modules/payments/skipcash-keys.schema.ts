import { z } from "zod";

// مفاتيح SkipCash الحقيقية: الـ Secret Key والـ Webhook Key نصوص طويلة جدًا (ممكن تعدّي 500 حرف)
const LABELS = { clientId: "Client ID", keyId: "Key ID", secretKey: "Secret Key", webhookKey: "Webhook Key" } as const;
const key = z.string().trim().min(8).max(5000);

export const skipcashKeysSchema = z.object({ clientId: key, keyId: key, secretKey: key, webhookKey: key, isTest: z.boolean().default(true) });

// رسالة بتقول أنهي خانة فيها المشكلة (من غير ما نرجّع أي قيمة)
export function skipcashKeysProblem(err: z.ZodError): string {
  const fields = [...new Set(err.issues.map((i) => LABELS[String(i.path[0]) as keyof typeof LABELS]).filter(Boolean))];
  return fields.length ? `Check these SkipCash values and paste them again: ${fields.join(", ")}.` : "Paste all four SkipCash values: Client ID, Key ID, Secret Key and Webhook Key.";
}
