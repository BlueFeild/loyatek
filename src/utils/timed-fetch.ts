// نداء خارجي بمهلة (PRD-R-11): من غيرها لو Meta أو Resend وقفت، العميل بيفضل مستني الحجز/الطلب لحد ما يزهق
// ويدوس تاني. المهلة بتشمل قراءة الرد كمان. لو النداء له signal خاص بيه بنسيبه
export const OUTGOING_TIMEOUT_MS = 10_000;

export function timedFetch(url: string | URL, init: RequestInit = {}, ms = OUTGOING_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(ms) });
}
