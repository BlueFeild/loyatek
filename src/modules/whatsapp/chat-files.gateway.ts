import { CHAT_FILE_LIMITS, isMetaFileHost } from "./chat-files.logic";
import type { ChatFileFetcher } from "./chat-files.service";
import { graphBase } from "./whatsapp.service";

// تنزيل ملف العميل من Meta: رقم الملف ← لينك مؤقت (5 دقايق) ← البايتات
export class MetaChatFileFetcher implements ChatFileFetcher {
  async fetch(token: string, phoneNumberId: string, mediaId: string) {
    const auth = { Authorization: `Bearer ${token}` };
    const meta = await fetch(`${graphBase()}/${encodeURIComponent(mediaId)}?phone_number_id=${encodeURIComponent(phoneNumberId)}`, { headers: auth, signal: AbortSignal.timeout(15_000) });
    const d = (await meta.json().catch(() => ({}))) as { url?: string; mime_type?: string; file_size?: number | string; error?: { message?: string; code?: number } };
    if (!meta.ok || !d.url) throw new Error(`Meta file lookup failed (${meta.status}, code ${d.error?.code ?? "?"}): ${d.error?.message ?? "no link"}`);
    if (Number(d.file_size) > CHAT_FILE_LIMITS.maxBytes) return { tooBig: true as const };
    if (!isMetaFileHost(d.url, graphBase())) throw new Error("Meta returned an unexpected file address");
    const res = await fetch(d.url, { headers: auth, redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!res.ok || !res.body) throw new Error(`Meta file download failed (${res.status})`);
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length;
      if (size > CHAT_FILE_LIMITS.maxBytes) return { tooBig: true as const };
      parts.push(Buffer.from(part));
    }
    if (!size) throw new Error("Meta sent an empty file");
    return { tooBig: false as const, data: Buffer.concat(parts), mimeType: typeof d.mime_type === "string" ? d.mime_type.split(";")[0].trim().toLowerCase() : null };
  }
}
