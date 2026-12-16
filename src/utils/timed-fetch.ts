// نداء خارجي بمهلة (PRD-R-11): من غيرها لو Meta أو Resend وقفت، العميل بيفضل مستني الحجز/الطلب لحد ما يزهق
// ويدوس تاني. المهلة بتشمل قراءة الرد كمان. لو النداء له signal خاص بيه بنسيبه
export const OUTGOING_TIMEOUT_MS = 10_000;

// الطلب وقع: هل اتأكدنا إنه ماوصلش؟ الاتصال نفسه مااتفتحش = فشل مؤكد (ينفع يتبعت تاني).
// أي حاجة تانية (مهلة، قطع في النص، رد مش مفهوم) = مش معروف: ممكن يكون اتنفّذ، فمايتبعتش تاني لوحده
const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
export function outcomeUnknown(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string; errors?: { code?: string }[] } })?.cause;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  return !(code && NOT_CONNECTED.has(code));
}

export function timedFetch(url: string | URL, init: RequestInit = {}, ms = OUTGOING_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(ms) });
}
